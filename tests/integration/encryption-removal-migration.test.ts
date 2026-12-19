import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const removalMigration = "20261218000000_remove_household_encryption";
const migrationsDirectory = path.resolve("prisma/migrations");
const ownedDatabases = new Set<string>();
const clients = new Set<PrismaClient>();
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;

const droppedTables = new Set(["HouseholdEncryption", "EncryptionOperation", "EncryptionStaging"]);
const encryptedColumnTables = new Set([
  "BillAnalysisReport",
  "BillAnalysisRequest",
  "BillReconciliationApplication",
  "VoiceProcessingAdmission",
  "Ledger",
  "Transaction",
  "NaturalLanguageRequest",
  "ImportCategoryMapping",
  "ImportMemberMapping",
  "AppEvent",
  "ImportDraft",
  "ImportDraftRow",
]);

let admin: PrismaClient;
let databaseUrl: URL;
let migrations: string[];

function ownedDatabase(name: string, requireOwnership = true) {
  if (!/^bb_encryption_removal_[a-f0-9]{32}$/.test(name) || (requireOwnership && !ownedDatabases.has(name))) {
    throw new Error("Unowned encryption removal database");
  }
  return quote(name);
}

async function executeMigrations(url: URL, selected: string[]) {
  if (!ownedDatabases.has(url.pathname.slice(1))) throw new Error("Migrations require an owned isolated database");
  if (selected.length === 0) return;
  const scripts = await Promise.all(selected.map((migration) => readFile(path.join(migrationsDirectory, migration, "migration.sql"), "utf8")));
  // Preserve migration boundaries, including enum changes that must commit before later scripts.
  const sql = scripts.map((script) => `${script}\nCOMMIT;\n`).join("\n");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["node_modules/prisma/build/index.js", "db", "execute", "--stdin", "--schema", "prisma/schema.prisma"], {
      cwd: process.cwd(),
      windowsHide: true,
      stdio: ["pipe", "ignore", "pipe"],
      env: {
        DATABASE_URL: url.toString(),
        NODE_ENV: "test",
        PATH: process.env.PATH ?? process.env.Path,
        SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
      },
    });
    let diagnostic = "";
    child.stderr.on("data", (chunk: Buffer) => {
      diagnostic = (diagnostic + chunk.toString()).slice(-16384);
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Isolated encryption removal migration timed out"));
    }, 60_000);
    child.once("error", () => {
      clearTimeout(timer);
      reject(new Error("Isolated encryption removal migration could not start"));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Isolated encryption removal migration failed: ${diagnostic.trim().slice(-400)}`));
    });
    child.stdin.end(sql);
  });
}

async function isolatedDatabase() {
  const name = `bb_encryption_removal_${randomUUID().replaceAll("-", "")}`;
  await admin.$executeRawUnsafe(`CREATE DATABASE ${ownedDatabase(name, false)} TEMPLATE template0`);
  ownedDatabases.add(name);
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  const client = new PrismaClient({ datasourceUrl: url.toString() });
  clients.add(client);
  const [{ current }] = await client.$queryRaw<Array<{ current: string }>>`SELECT current_database() AS current`;
  if (current !== name) throw new Error("Encryption removal client did not select its isolated database");
  return { client, url };
}

async function schemaShape(client: PrismaClient) {
  return client.$queryRaw<Array<{ table_name: string; column_name: string; udt_name: string; is_nullable: string; column_default: string | null }>>`
    SELECT table_name, column_name, udt_name, is_nullable, column_default
    FROM information_schema.columns WHERE table_schema = 'public'
    ORDER BY table_name COLLATE "C", ordinal_position`;
}

function isDroppedColumn(tableName: string, columnName: string) {
  if (encryptedColumnTables.has(tableName) && (columnName === "encrypted_payload" || columnName === "encryption_revision")) {
    return true;
  }
  if (tableName === "BillAnalysisRequest" && (columnName === "mode_revision" || columnName === "config_mode")) {
    return true;
  }
  return false;
}

function canonicalSortKey(item: Record<string, unknown>) {
  const keys = Object.keys(item).sort();
  return JSON.stringify(keys.map((key) => [key, item[key]]));
}

async function snapshot(client: PrismaClient, stripDropped = false) {
  const tables = await client.$queryRaw<Array<{ name: string }>>`
    SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename COLLATE "C"`;
  const rows = [];
  for (const { name } of tables) {
    if (stripDropped && droppedTables.has(name)) continue;
    const [{ value }] = await client.$queryRawUnsafe<Array<{ value: string }>>(
      `SELECT COALESCE(jsonb_agg(to_jsonb(original) ORDER BY to_jsonb(original)::text), '[]'::jsonb)::text AS value
       FROM "public".${quote(name)} original`,
    );
    const parsed = (JSON.parse(value) as Array<Record<string, unknown>>).map((item) => {
      if (!stripDropped) return item;
      const cleaned: Record<string, unknown> = {};
      for (const [col, val] of Object.entries(item)) {
        if (!isDroppedColumn(name, col)) cleaned[col] = val;
      }
      return cleaned;
    });
    parsed.sort((left, right) => canonicalSortKey(left).localeCompare(canonicalSortKey(right)));
    rows.push({ name, rows: parsed });
  }
  return rows;
}

async function assertEncryptionRemoved(client: PrismaClient) {
  const [{ he, eo, es }] = await client.$queryRaw<Array<{ he: string | null; eo: string | null; es: string | null }>>`
    SELECT to_regclass('public."HouseholdEncryption"')::text AS he,
      to_regclass('public."EncryptionOperation"')::text AS eo,
      to_regclass('public."EncryptionStaging"')::text AS es`;
  expect(he).toBeNull();
  expect(eo).toBeNull();
  expect(es).toBeNull();

  const remainingColumns = await client.$queryRaw<Array<{ table_name: string; column_name: string }>>`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name IN ('encrypted_payload', 'encryption_revision', 'mode_revision', 'config_mode')`;
  expect(remainingColumns).toEqual([]);
}

async function businessFixture(client: PrismaClient) {
  const stamp = new Date("2026-10-01T01:02:03.456Z");
  const ids = Object.fromEntries([
    "household",
    "disabledHousehold",
    "ownerUser",
    "formerUser",
    "disabledUser",
    "owner",
    "former",
    "disabledOwner",
    "ledger",
    "archive",
    "disabledLedger",
    "category",
    "active",
    "deleted",
    "session",
    "revoked",
    "event",
    "draft",
    "row",
    "catMap",
    "memMap",
    "nlReq",
    "voiceAdm",
    "lease",
    "report",
    "analysisReq",
    "reconcileApp",
    "terminalOp",
  ].map((key) => [key, randomUUID()]));

  await client.$executeRaw`
    INSERT INTO "Household" (id, name, base_currency, timezone, created_at)
    VALUES (${ids.household}, 'Synthetic plaintext household', 'CNY', 'Asia/Shanghai', ${stamp}),
           (${ids.disabledHousehold}, 'Synthetic previously disabled household', 'CNY', 'Asia/Shanghai', ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "HouseholdEncryption" (household_id, mode, revision, generation, key_version, sealed_key_ring, recovery_digest, active_operation_id, created_at, updated_at)
    VALUES (${ids.household}, 'UNENCRYPTED', 0, NULL, 0, NULL, NULL, NULL, ${stamp}, ${stamp}),
           (${ids.disabledHousehold}, 'UNENCRYPTED', 4, 'gen-old', 2, 'BBR1.synthetic_residual_ring', 'synthetic_digest', NULL, ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "EncryptionOperation" (id, household_id, user_id, member_id, app_session_id, kind, status, source_mode, source_revision, barrier_revision, created_at, expires_at, completed_at)
    VALUES (${ids.terminalOp}, ${ids.disabledHousehold}, ${ids.disabledUser}, ${ids.disabledOwner}, ${ids.session}, 'DISABLE', 'COMMITTED', 'ENCRYPTED', 3, 4, ${stamp}, ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "EncryptionStaging" (operation_id, model, entity_id, source_digest, target)
    VALUES (${ids.terminalOp}, 'transaction', ${ids.active}, 'synthetic_digest', '{"ok":true}'::jsonb)`;

  await client.$executeRaw`
    INSERT INTO "User" (id, email, display_name, password_hash, status, created_at, updated_at)
    VALUES (${ids.ownerUser}, 'enc-rem-owner@example.com', 'Owner', 'SYNTHETIC_HASH', 'ACTIVE', ${stamp}, ${stamp}),
           (${ids.formerUser}, 'enc-rem-former@example.com', 'Former', 'SYNTHETIC_HASH', 'DEACTIVATED', ${stamp}, ${stamp}),
           (${ids.disabledUser}, 'enc-rem-disabled@example.com', 'DisabledOwner', 'SYNTHETIC_HASH', 'ACTIVE', ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "HouseholdMember" (id, household_id, user_id, role, member_name, joined_at, left_at)
    VALUES (${ids.owner}, ${ids.household}, ${ids.ownerUser}, 'OWNER', 'Current owner', ${stamp}, NULL),
           (${ids.former}, ${ids.household}, ${ids.formerUser}, 'MEMBER', 'Historical member', ${stamp}, ${stamp}),
           (${ids.disabledOwner}, ${ids.disabledHousehold}, ${ids.disabledUser}, 'OWNER', 'Disabled owner', ${stamp}, NULL)`;

  await client.$executeRaw`
    INSERT INTO "Ledger" (id, household_id, name, is_default, accepts_legacy_drafts, archived_at, created_at, updated_at)
    VALUES (${ids.ledger}, ${ids.household}, 'Default', true, true, NULL, ${stamp}, ${stamp}),
           (${ids.archive}, ${ids.household}, 'Archived', false, false, ${stamp}, ${stamp}, ${stamp}),
           (${ids.disabledLedger}, ${ids.disabledHousehold}, 'Default', true, true, NULL, ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "Category" (id, type, name, sort_order, is_active)
    VALUES (${ids.category}, 'EXPENSE', 'Dining', 1, true)`;

  await client.$executeRaw`
    INSERT INTO "Transaction" (id, household_id, ledger_id, type, actor_member_id, created_by_member_id, client_request_id, category_id, amount_fen, occurred_at, note, source, source_fingerprint, source_imported_at, created_at, updated_at, deleted_at)
    VALUES (${ids.active}, ${ids.household}, ${ids.ledger}, 'EXPENSE', ${ids.former}, ${ids.owner}, ${randomUUID()}, ${ids.category}, 12345, ${stamp}, 'SYNTHETIC_NOTE', 'wechat_pay', 'SYNTHETIC_FP', ${stamp}, ${stamp}, ${stamp}, NULL),
           (${ids.deleted}, ${ids.household}, ${ids.archive}, 'EXPENSE', ${ids.owner}, ${ids.owner}, NULL, ${ids.category}, 6789, ${stamp}, NULL, NULL, NULL, NULL, ${stamp}, ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "AppSession" (id, session_key, user_id, member_id, login_at, last_seen_at, expires_at, revoked_at, created_at, updated_at)
    VALUES (${ids.session}, 'SYNTHETIC_ACTIVE_SESSION', ${ids.ownerUser}, ${ids.owner}, ${stamp}, ${stamp}, '2030-01-01T00:00:00Z'::timestamp, NULL, ${stamp}, ${stamp}),
           (${ids.revoked}, 'SYNTHETIC_REVOKED_SESSION', ${ids.formerUser}, ${ids.former}, ${stamp}, ${stamp}, ${stamp}, ${stamp}, ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "AppEvent" (id, event_type, household_id, member_id, path, summary, metadata, created_at)
    VALUES (${ids.event}, 'TRANSACTION_CREATED', ${ids.household}, ${ids.owner}, '/add', 'SYNTHETIC_EVENT', '{"count":1}'::jsonb, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "ImportDraft" (id, household_id, ledger_id, source, status, file_name, created_by_member_id, created_at, updated_at)
    VALUES (${ids.draft}, ${ids.household}, ${ids.ledger}, 'wechat_pay', 'PENDING', 'synthetic.xlsx', ${ids.owner}, ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "ImportDraftRow" (id, draft_id, row_number, transaction_type, occurred_at, amount_fen, actor_member_id, created_by_member_id, category_id, note, source_fingerprint, status, created_at, updated_at)
    VALUES (${ids.row}, ${ids.draft}, 1, 'EXPENSE', ${stamp}, 12345, ${ids.former}, ${ids.owner}, ${ids.category}, 'SYNTHETIC_DRAFT_NOTE', 'SYNTHETIC_DRAFT_FP', 'READY', ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "ImportCategoryMapping" (id, household_id, source, transaction_type, primary_category, secondary_category, category_id, created_at, updated_at)
    VALUES (${ids.catMap}, ${ids.household}, 'wechat_pay', 'EXPENSE', 'Dining', '', ${ids.category}, ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "ImportMemberMapping" (id, household_id, source, external_name, member_id, created_at, updated_at)
    VALUES (${ids.memMap}, ${ids.household}, 'sui_shou_ji', 'Owner', ${ids.owner}, ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "NaturalLanguageRequest" (id, household_id, ledger_id, created_by_member_id, client_request_id, input_hash, reference_at, status, result, created_at, updated_at)
    VALUES (${ids.nlReq}, ${ids.household}, ${ids.ledger}, ${ids.owner}, ${randomUUID()}, 'SYNTHETIC_HASH', ${stamp}, 'SUCCEEDED', '{"rows":[]}'::jsonb, ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "VoiceProcessingAdmission" (id, client_request_id, user_id, household_id, member_id, ledger_id, app_session_id, audio_hash, text_hash, expires_at, created_at)
    VALUES (${ids.voiceAdm}, ${randomUUID()}, ${ids.ownerUser}, ${ids.household}, ${ids.owner}, ${ids.ledger}, ${ids.session}, 'SYNTHETIC_AUDIO_HASH', 'SYNTHETIC_TEXT_HASH', '2030-01-01T00:00:00Z'::timestamp, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "ResourceLease" (token, kind, household_id, member_id, expires_at, created_at)
    VALUES (${ids.lease}, 'ai', ${ids.household}, ${ids.owner}, '2030-01-01T00:00:00Z'::timestamp, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "ResourceExecution" (token, created_at, charged_at, charged_calls)
    VALUES (${ids.lease}, ${stamp}, ${stamp}, 2)`;

  await client.$executeRaw`
    INSERT INTO "BillAnalysisReport" (id, household_id, created_by_member_id, definition, content, input_hash, generation, generated_at, created_at, updated_at)
    VALUES (${ids.report}, ${ids.household}, ${ids.owner}, '{"scope":"month"}'::jsonb, '{"groups":[]}'::jsonb, 'SYNTHETIC_REPORT_HASH', 1, ${stamp}, ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "BillAnalysisRequest" (id, household_id, created_by_member_id, original_app_session_id, client_request_id, status, report_id, generation, definition, mode_revision, config_mode, created_at, updated_at)
    VALUES (${ids.analysisReq}, ${ids.household}, ${ids.owner}, ${ids.session}, ${randomUUID()}, 'SUCCEEDED', ${ids.report}, 1, '{"scope":"month"}'::jsonb, 0, 'UNENCRYPTED', ${stamp}, ${stamp})`;

  await client.$executeRaw`
    INSERT INTO "BillReconciliationApplication" (id, household_id, created_by_member_id, client_request_id, report_id, generation, status, definition, created_at, updated_at)
    VALUES (${ids.reconcileApp}, ${ids.household}, ${ids.owner}, ${randomUUID()}, ${ids.report}, 1, 'SUCCEEDED', '{"actions":[]}'::jsonb, ${stamp}, ${stamp})`;

  return ids;
}

beforeAll(async () => {
  process.loadEnvFile(".env.example");
  databaseUrl = new URL(process.env.DATABASE_URL ?? "");
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1"].includes(databaseUrl.hostname) || !/_(?:dev|test)$/.test(databaseUrl.pathname)) {
    throw new Error("Encryption removal tests require a local development/test database");
  }
  databaseUrl.searchParams.set("schema", "public");
  admin = new PrismaClient({ datasourceUrl: databaseUrl.toString() });
  const [{ allowed }] = await admin.$queryRaw<Array<{ allowed: boolean }>>`SELECT rolcreatedb OR rolsuper AS allowed FROM pg_roles WHERE rolname = current_user`;
  if (!allowed) throw new Error("Isolated encryption removal tests require local CREATE DATABASE permission");
  migrations = (await readdir(migrationsDirectory, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
});

afterAll(async () => {
  for (const client of clients) await client.$disconnect();
  for (const name of ownedDatabases) {
    await admin.$executeRawUnsafe(`DROP DATABASE ${ownedDatabase(name)}`);
    ownedDatabases.delete(name);
  }
  await admin?.$disconnect();
}, 30_000);

describe("household encryption removal migration", () => {
  it("drops encryption tables and columns losslessly while tolerating residual sealed_key_ring on UNENCRYPTED households", async () => {
    expect(migrations).toContain(removalMigration);
    const { client, url } = await isolatedDatabase();
    await executeMigrations(url, migrations.filter((name) => name !== removalMigration));
    await businessFixture(client);

    const beforeRows = await snapshot(client, true);
    const beforeShape = (await schemaShape(client)).filter(
      ({ table_name, column_name }) => !droppedTables.has(table_name) && !isDroppedColumn(table_name, column_name),
    );

    await executeMigrations(url, [removalMigration]);

    await assertEncryptionRemoved(client);
    expect(await snapshot(client, false)).toEqual(beforeRows);
    expect(await schemaShape(client)).toEqual(beforeShape);
  }, 120_000);

  it.each([
    {
      name: "HouseholdEncryption mode <> UNENCRYPTED",
      mutate: async (client: PrismaClient, ids: Record<string, string>) => {
        await client.$executeRaw`UPDATE "HouseholdEncryption" SET mode = 'ENCRYPTED' WHERE household_id = ${ids.household}`;
      },
    },
    {
      name: "HouseholdEncryption active_operation_id IS NOT NULL",
      mutate: async (client: PrismaClient, ids: Record<string, string>) => {
        await client.$executeRaw`UPDATE "HouseholdEncryption" SET active_operation_id = ${ids.terminalOp} WHERE household_id = ${ids.disabledHousehold}`;
      },
    },
    {
      name: "non-terminal EncryptionOperation",
      mutate: async (client: PrismaClient, ids: Record<string, string>) => {
        await client.$executeRaw`UPDATE "EncryptionOperation" SET status = 'PREPARED', completed_at = NULL WHERE id = ${ids.terminalOp}`;
      },
    },
    {
      name: "non-null encrypted_payload on Transaction",
      mutate: async (client: PrismaClient, ids: Record<string, string>) => {
        await client.$executeRaw`UPDATE "Transaction" SET encrypted_payload = 'BBE1.synthetic' WHERE id = ${ids.active}`;
      },
    },
    {
      name: "non-null encryption_revision on BillReconciliationApplication",
      mutate: async (client: PrismaClient, ids: Record<string, string>) => {
        await client.$executeRaw`UPDATE "BillReconciliationApplication" SET encryption_revision = 'rev-1' WHERE id = ${ids.reconcileApp}`;
      },
    },
    {
      name: "BillAnalysisRequest config_mode <> UNENCRYPTED",
      mutate: async (client: PrismaClient, ids: Record<string, string>) => {
        await client.$executeRaw`UPDATE "BillAnalysisRequest" SET config_mode = 'ENCRYPTED' WHERE id = ${ids.analysisReq}`;
      },
    },
  ])("aborts and leaves schema and data untouched when $name", async ({ mutate }) => {
    expect(migrations).toContain(removalMigration);
    const { client, url } = await isolatedDatabase();
    await executeMigrations(url, migrations.filter((name) => name !== removalMigration));
    const ids = await businessFixture(client);
    await mutate(client, ids);

    const beforeRows = await snapshot(client, false);
    const beforeShape = await schemaShape(client);

    await expect(executeMigrations(url, [removalMigration])).rejects.toThrow();

    expect(await snapshot(client, false)).toEqual(beforeRows);
    expect(await schemaShape(client)).toEqual(beforeShape);
  }, 120_000);

  it("replays the entire migration chain into a fresh database without encryption storage", async () => {
    expect(migrations).toContain(removalMigration);
    const { client, url } = await isolatedDatabase();
    await executeMigrations(url, migrations);
    await assertEncryptionRemoved(client);
    const tables = [...new Set((await schemaShape(client)).map(({ table_name }) => table_name))];
    expect(tables).toEqual(expect.arrayContaining([
      "Household",
      "HouseholdMember",
      "Ledger",
      "Transaction",
      "AppEvent",
      "AppSession",
      "ImportDraft",
      "ImportDraftRow",
      "NaturalLanguageRequest",
      "VoiceProcessingAdmission",
      "ResourceLease",
      "ResourceExecution",
      "BillAnalysisReport",
      "BillAnalysisRequest",
      "BillReconciliationApplication",
    ]));
  }, 120_000);
});

-- Pre-check: abort before dropping any encryption schema if encrypted or in-progress state exists.
DO $$
DECLARE
  protected_table TEXT;
  found_encrypted BOOLEAN;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "HouseholdEncryption"
    WHERE "mode" <> 'UNENCRYPTED' OR "active_operation_id" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Cannot remove household encryption: found non-UNENCRYPTED or active household encryption configuration';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "EncryptionOperation"
    WHERE "status" NOT IN ('COMMITTED', 'ABORTED', 'EXPIRED')
  ) THEN
    RAISE EXCEPTION 'Cannot remove household encryption: found non-terminal EncryptionOperation rows';
  END IF;

  FOREACH protected_table IN ARRAY ARRAY[
    'BillAnalysisReport',
    'BillAnalysisRequest',
    'BillReconciliationApplication',
    'VoiceProcessingAdmission',
    'Ledger',
    'Transaction',
    'NaturalLanguageRequest',
    'ImportCategoryMapping',
    'ImportMemberMapping',
    'AppEvent',
    'ImportDraft',
    'ImportDraftRow'
  ] LOOP
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM %I WHERE "encrypted_payload" IS NOT NULL OR "encryption_revision" IS NOT NULL)',
      protected_table
    ) INTO found_encrypted;
    IF found_encrypted THEN
      RAISE EXCEPTION 'Cannot remove household encryption: table % still contains encrypted payload or revision rows', protected_table;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM "BillAnalysisRequest"
    WHERE "config_mode" <> 'UNENCRYPTED'
  ) THEN
    RAISE EXCEPTION 'Cannot remove household encryption: found BillAnalysisRequest rows with non-UNENCRYPTED config_mode';
  END IF;
END $$;

-- Drop dedicated encryption tables in foreign-key dependency order.
DROP TABLE "EncryptionStaging";
DROP TABLE "EncryptionOperation";
DROP TABLE "HouseholdEncryption";

-- Drop encryption storage columns from business tables.
ALTER TABLE "BillAnalysisReport"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision";

ALTER TABLE "BillAnalysisRequest"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision",
  DROP COLUMN "mode_revision",
  DROP COLUMN "config_mode";

ALTER TABLE "BillReconciliationApplication"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision";

ALTER TABLE "VoiceProcessingAdmission"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision";

ALTER TABLE "Ledger"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision";

ALTER TABLE "Transaction"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision";

ALTER TABLE "NaturalLanguageRequest"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision";

ALTER TABLE "ImportCategoryMapping"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision";

ALTER TABLE "ImportMemberMapping"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision";

ALTER TABLE "AppEvent"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision";

ALTER TABLE "ImportDraft"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision";

ALTER TABLE "ImportDraftRow"
  DROP COLUMN "encrypted_payload",
  DROP COLUMN "encryption_revision";

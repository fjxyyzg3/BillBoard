import { ImportRowDecision, TransactionType } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  defaultDecisionForDuplicateCandidates,
  extractPaymentChannelHint,
  getDuplicateCandidatesConfidence,
  isChannelMatched,
  isDateOnlyTimestamp,
  isNoteSimilar,
  recomputeCandidatesForActorMember,
  resolveRecomputedPossibleDuplicateDecision,
  scoreCrossSourceCandidates,
  type DuplicateCandidate,
} from "@/lib/imports/cross-source-dedupe";
import { ALIPAY_SOURCE, CMB_SOURCE, WECHAT_PAY_SOURCE } from "@/lib/imports/types";

describe("cross-source dedupe primitives", () => {
  it("extracts cmb payment channel hint while excluding credit cards", () => {
    expect(extractPaymentChannelHint("招商银行储蓄卡(1234)")).toBe("cmb");
    expect(extractPaymentChannelHint("招行一卡通(8888)")).toBe("cmb");
    expect(extractPaymentChannelHint("招商银行信用卡(5678)")).toBeUndefined();
    expect(extractPaymentChannelHint("招行贷记卡(5678)")).toBeUndefined();
    expect(extractPaymentChannelHint("零钱")).toBeUndefined();
  });

  it("identifies date-only timestamps for CMB and midnight manual records", () => {
    expect(isDateOnlyTimestamp(CMB_SOURCE, new Date("2026-06-10T12:30:00+08:00"))).toBe(true);
    expect(isDateOnlyTimestamp(null, new Date("2026-06-10T00:00:00.000+08:00"))).toBe(true);
    expect(isDateOnlyTimestamp(null, new Date("2026-06-10T12:00:00.000+08:00"))).toBe(false);
    expect(isDateOnlyTimestamp(WECHAT_PAY_SOURCE, new Date("2026-06-10T00:00:00.000+08:00"))).toBe(false);
  });

  it("strips generic bank and payment stop-words when comparing notes", () => {
    expect(
      isNoteSimilar(
        "招商银行：快捷支付；对手信息：财付通-永辉超市",
        "交易对方：永辉超市；商品：蔬菜水果",
      ),
    ).toBe(true);
    expect(
      isNoteSimilar(
        "招商银行：快捷支付；对手信息：银联快捷支付",
        "快捷支付",
      ),
    ).toBe(false);
    expect(
      isNoteSimilar(
        "招商银行：银联消费；对手信息：星巴克",
        "支付",
      ),
    ).toBe(false);
  });

  it("matches bidirectional CMB and WeChat/Alipay channel hints accurately", () => {
    expect(
      isChannelMatched({
        rowSource: WECHAT_PAY_SOURCE,
        rowPaymentChannelHint: "cmb",
        rowText: "交易对方：星巴克",
        candidateSource: CMB_SOURCE,
        candidateNote: "招商银行：快捷支付；对手信息：财付通-星巴克",
      }),
    ).toBe(true);
    // Credit card payment has no cmb debit hint -> does not match CMB debit statement.
    expect(
      isChannelMatched({
        rowSource: WECHAT_PAY_SOURCE,
        rowPaymentChannelHint: undefined,
        rowText: "交易对方：星巴克",
        candidateSource: CMB_SOURCE,
        candidateNote: "招商银行：快捷支付；对手信息：财付通-星巴克",
      }),
    ).toBe(false);
    // CMB uploading after WeChat/Alipay relies on CMB channel indicator + candidate source.
    expect(
      isChannelMatched({
        rowSource: CMB_SOURCE,
        rowText: "招商银行：快捷支付；对手信息：支付宝-滴滴出行",
        candidateSource: ALIPAY_SOURCE,
        candidateNote: "交易对方：滴滴出行",
      }),
    ).toBe(true);
    expect(
      isChannelMatched({
        rowSource: CMB_SOURCE,
        rowText: "招商银行：快捷支付；对手信息：支付宝-滴滴出行",
        candidateSource: WECHAT_PAY_SOURCE,
        candidateNote: "交易对方：滴滴出行",
      }),
    ).toBe(false);
  });
});

describe("scoreCrossSourceCandidates", () => {
  it("excludes opposite transaction types and scores high vs low tiers accurately", () => {
    const scored = scoreCrossSourceCandidates({
      rowSource: WECHAT_PAY_SOURCE,
      rowType: TransactionType.EXPENSE,
      rowOccurredAt: new Date("2026-06-10T12:10:00+08:00"),
      rowActorMemberId: "member-a",
      rowText: "交易对方：麦当劳；商品：汉堡套餐",
      candidates: [
        {
          id: "opposite-type",
          amountFen: 2000,
          categoryId: "cat-inc",
          occurredAt: new Date("2026-06-10T12:11:00+08:00"),
          source: ALIPAY_SOURCE,
          type: TransactionType.INCOME,
          actorMemberId: "member-a",
          ledgerId: "ledger-1",
          note: "麦当劳退款",
        },
        {
          id: "different-member",
          amountFen: 2000,
          categoryId: "cat-exp",
          occurredAt: new Date("2026-06-10T12:11:00+08:00"),
          source: ALIPAY_SOURCE,
          type: TransactionType.EXPENSE,
          actorMemberId: "member-b",
          ledgerId: "ledger-1",
          note: "交易对方：麦当劳",
        },
        {
          id: "same-member-close",
          amountFen: 2000,
          categoryId: "cat-exp",
          occurredAt: new Date("2026-06-10T12:15:00+08:00"),
          source: ALIPAY_SOURCE,
          type: TransactionType.EXPENSE,
          actorMemberId: "member-a",
          ledgerId: "ledger-1",
          note: "午饭",
        },
      ],
    });

    expect(scored.map((c) => c.id)).toEqual(["same-member-close", "different-member"]);
    expect(scored[0]?.confidence).toBe("high");
    expect(scored[0]?.reasons).toContain("SAME_MEMBER");
    expect(scored[0]?.reasons).toContain("TIME_CLOSE");
    expect(scored[1]?.confidence).toBe("low");
    expect(scored[1]?.reasons).toContain("DIFFERENT_MEMBER");
    expect(defaultDecisionForDuplicateCandidates(scored)).toBe(ImportRowDecision.SKIP);
  });

  it("marks same-member far-apart unrelated exact timestamps as low confidence (default KEEP)", () => {
    const scored = scoreCrossSourceCandidates({
      rowSource: WECHAT_PAY_SOURCE,
      rowType: TransactionType.EXPENSE,
      rowOccurredAt: new Date("2026-06-10T09:00:00+08:00"),
      rowActorMemberId: "member-a",
      rowText: "交易对方：瑞幸咖啡",
      candidates: [
        {
          id: "far-unrelated",
          amountFen: 3000,
          categoryId: "cat-exp",
          occurredAt: new Date("2026-06-10T19:00:00+08:00"),
          source: ALIPAY_SOURCE,
          type: TransactionType.EXPENSE,
          actorMemberId: "member-a",
          ledgerId: "ledger-1",
          note: "交易对方：盒马鲜生",
        },
      ],
    });

    expect(scored).toHaveLength(1);
    expect(scored[0]?.confidence).toBe("low");
    expect(scored[0]?.reasons).toContain("TIME_FAR");
    expect(defaultDecisionForDuplicateCandidates(scored)).toBe(ImportRowDecision.KEEP);
  });

  it("treats legacy candidates without confidence field conservatively as high", () => {
    const legacy: DuplicateCandidate[] = [
      {
        id: "legacy-1",
        amountFen: 5000,
        categoryId: "cat-1",
        occurredAt: "2026-06-10T04:00:00.000Z",
        source: null,
        type: TransactionType.EXPENSE,
      },
    ];
    expect(getDuplicateCandidatesConfidence(legacy)).toBe("high");
    expect(defaultDecisionForDuplicateCandidates(legacy)).toBe(ImportRowDecision.SKIP);
  });

  it("recomputes confidence on member change and preserves manual decision overrides", () => {
    const initial = scoreCrossSourceCandidates({
      rowSource: WECHAT_PAY_SOURCE,
      rowType: TransactionType.EXPENSE,
      rowOccurredAt: new Date("2026-06-10T12:00:00+08:00"),
      rowActorMemberId: "member-a",
      rowText: "午饭",
      candidates: [
        {
          id: "tx-a",
          amountFen: 2000,
          categoryId: "cat-exp",
          occurredAt: new Date("2026-06-10T12:05:00+08:00"),
          source: null,
          type: TransactionType.EXPENSE,
          actorMemberId: "member-a",
          ledgerId: "ledger-1",
          note: "手工午饭",
        },
      ],
    });
    expect(initial[0]?.confidence).toBe("high");

    // Reassign row to member-b -> drops from high to low.
    const recomputed = recomputeCandidatesForActorMember({
      candidates: initial,
      rowSource: WECHAT_PAY_SOURCE,
      rowOccurredAt: new Date("2026-06-10T12:00:00+08:00"),
      rowActorMemberId: "member-b",
      rowText: "午饭",
    });
    expect(recomputed[0]?.confidence).toBe("low");
    expect(recomputed[0]?.reasons).toContain("DIFFERENT_MEMBER");

    // Unmodified row (was SKIP = old high default) updates to KEEP (new low default).
    expect(
      resolveRecomputedPossibleDuplicateDecision({
        currentDecision: ImportRowDecision.SKIP,
        oldCandidates: initial,
        newCandidates: recomputed,
      }),
    ).toBe(ImportRowDecision.KEEP);

    // Manually overridden row (user forced KEEP when it was high) stays KEEP even if flipped back to high.
    const flippedBack = recomputeCandidatesForActorMember({
      candidates: recomputed,
      rowSource: WECHAT_PAY_SOURCE,
      rowOccurredAt: new Date("2026-06-10T12:00:00+08:00"),
      rowActorMemberId: "member-a",
      rowText: "午饭",
    });
    expect(
      resolveRecomputedPossibleDuplicateDecision({
        currentDecision: ImportRowDecision.KEEP,
        oldCandidates: initial,
        newCandidates: flippedBack,
      }),
    ).toBe(ImportRowDecision.KEEP);
  });
});

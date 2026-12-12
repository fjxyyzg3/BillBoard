import type { BillAnalyzer, BillReconciler, ImportAgentClassifier, NaturalLanguageParser } from "./runtime";
import { createWheelMakerBillAnalyzer, createWheelMakerBillReconciler, createWheelMakerClassifier, createWheelMakerNaturalLanguageParser } from "./wheelmaker";

export interface AgentRuntimes {
  provider: "wheelmaker";
  classify: ImportAgentClassifier;
  parseExpenses: NaturalLanguageParser;
  analyzeBill: BillAnalyzer;
  reconcileBill: BillReconciler;
}

export function createAgentRuntimes(env: Partial<NodeJS.ProcessEnv> = process.env): AgentRuntimes {
  const connection = {
    baseUrl: env.WHEELMAKER_BASE_URL ?? "",
    apiKey: env.WHEELMAKER_API_KEY ?? "",
  };
  const importOptions = {
    ...connection,
    model: env.IMPORT_AGENT_MODEL,
    reasoningEffort: env.IMPORT_AGENT_REASONING_EFFORT,
  };
  const billOptions = {
    ...connection,
    model: env.BILL_ANALYSIS_AGENT_MODEL,
    reasoningEffort: env.BILL_ANALYSIS_AGENT_REASONING_EFFORT,
  };
  return {
    provider: "wheelmaker",
    classify: createWheelMakerClassifier(importOptions),
    parseExpenses: createWheelMakerNaturalLanguageParser(importOptions),
    analyzeBill: createWheelMakerBillAnalyzer(billOptions),
    reconcileBill: createWheelMakerBillReconciler(billOptions),
  };
}

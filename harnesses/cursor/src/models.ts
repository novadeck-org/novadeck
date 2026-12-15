import type { Choice, Effort, Install, Model } from "@novadeck/harness-core/harness"

export const readModels = async (_install: Install): Promise<readonly Model[]> => []

export const choose = (_choice: Choice = {}): readonly string[] => []

export const unlistedEfforts = async (
  _install: Install,
  _model: string,
): Promise<readonly Effort[]> => []
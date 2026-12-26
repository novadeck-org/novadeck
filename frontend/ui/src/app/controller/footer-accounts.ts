import {
  accountUsage,
  sameAccounts,
  type AccountReading,
  type AgentAccount,
  type AgentSeat,
  type MachineWords,
} from "@novadeck/core/agents/account-usage"
import type { Telemetry } from "@novadeck/core/agents/telemetry"
import { createStore, type Store } from "@novadeck/core/store"
import { useCallback, useSyncExternalStore } from "react"

import { useStoreSelector } from "./useStoreSelector"

const noReadings = createStore<readonly AccountReading[]>([])

// The footer's subscriptions, worked out from what the running agents report and what the
// runner read of their accounts: a new list only when what it shows changed, so a report
// that moves only a context leaves it be.
export const useAccounts = (
  telemetry: Store<Telemetry>,
  seats: readonly AgentSeat[],
  now: number,
  order: readonly string[],
  machines?: MachineWords,
  accountLimits: Store<readonly AccountReading[]> = noReadings,
): readonly AgentAccount[] => {
  // Readings arrive a few times an hour, so they are read whole.
  const readings = useSyncExternalStore(accountLimits.subscribe, accountLimits.getSnapshot)
  return useStoreSelector(
    telemetry,
    useCallback(
      (held: Telemetry) => accountUsage(seats, held, now, order, machines, readings),
      [seats, now, order, machines, readings],
    ),
    sameAccounts,
  )
}

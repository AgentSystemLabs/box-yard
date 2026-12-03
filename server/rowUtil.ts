// Small helpers for database rows, shared by the Store and the modules that keep tables of their own.
import { randomUUID } from "node:crypto"

export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`

/** Parse JSON text, or return the fallback when it's empty or invalid. */
export const json = <T>(text: string | null | undefined, fallback: T): T => {
  if (!text) return fallback
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

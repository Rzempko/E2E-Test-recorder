import type { z } from 'zod';
import type {
  BrowserStateSchema,
  BrowserStatusSchema,
  ConfigInfoSchema,
  ConfigSourceSchema,
  SessionStateSchema,
  SessionStatusSchema,
  ScenarioSummarySchema,
  ScenarioDetailSchema,
  SecretInfoSchema,
  StoredFileInfoSchema,
  PickedElementSchema,
} from './ipc.schema';

export type BrowserState = z.infer<typeof BrowserStateSchema>;
export type BrowserStatus = z.infer<typeof BrowserStatusSchema>;
export type SessionState = z.infer<typeof SessionStateSchema>;
export type SessionStatus = z.infer<typeof SessionStatusSchema>;
export type ConfigSource = z.infer<typeof ConfigSourceSchema>;
export type ConfigInfo = z.infer<typeof ConfigInfoSchema>;
export type ScenarioSummary = z.infer<typeof ScenarioSummarySchema>;
export type ScenarioDetail = z.infer<typeof ScenarioDetailSchema>;
export type SecretInfo = z.infer<typeof SecretInfoSchema>;
export type StoredFileInfo = z.infer<typeof StoredFileInfoSchema>;
export type PickedElement = z.infer<typeof PickedElementSchema>;

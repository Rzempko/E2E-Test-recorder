import { z } from 'zod';

/**
 * Polecenia menu aplikacji (natywne menu okna) i skrótów klawiszowych.
 * Proces main buduje menu, a wybór polecenia przekazuje do panelu,
 * który trzyma stan projektu.
 */
export const MENU_COMMANDS = [
  'file.newProject',
  'file.open',
  'file.openRecent',
  'file.save',
  'file.saveAs',
  'file.saveAndClose',
  'file.newScenario',
  'file.import',
  'file.export',
  'edit.undo',
  'edit.redo',
  'edit.cut',
  'edit.copy',
  'edit.paste',
  'edit.duplicate',
  'edit.delete',
  'edit.find',
  'insert.verify',
  'insert.wait',
  'insert.step',
  'insert.pick',
  'step.moveUp',
  'step.moveDown',
  'step.toggle',
  'run.record',
  'run.pause',
  'run.stopRecording',
  'run.play',
  'run.playFrom',
  'run.playTo',
  'run.playStep',
  'run.playAll',
  'run.stop',
  'tools.reports',
  'tools.settings',
  'view.toggleTree',
  'view.toggleProps',
  'help.shortcuts',
] as const;

export type MenuCommand = (typeof MENU_COMMANDS)[number];

export const MenuCommandEventSchema = z.object({
  command: z.enum(MENU_COMMANDS),
  /** Argument polecenia (ścieżka ostatniego projektu, typ kroku). */
  arg: z.string().optional(),
});
export type MenuCommandEvent = z.infer<typeof MenuCommandEventSchema>;

/** Stan panelu potrzebny do włączania/wyłączania pozycji menu. */
export const MenuStateSchema = z.strictObject({
  dirty: z.boolean(),
  canUndo: z.boolean(),
  canRedo: z.boolean(),
  hasScenario: z.boolean(),
  hasStep: z.boolean(),
  canPaste: z.boolean(),
  recorder: z.enum(['idle', 'recording', 'paused']),
  running: z.boolean(),
  /** Fokus w polu tekstowym panelu – Cofnij/Kopiuj/Wklej działają wtedy na tekście. */
  textFocus: z.boolean(),
  projectName: z.string().max(200),
  projectPath: z.string().max(4096).nullable(),
});
export type MenuState = z.infer<typeof MenuStateSchema>;

export const ContextMenuItemSchema = z.union([
  z.strictObject({ id: z.string().max(60), label: z.string().max(120), enabled: z.boolean().optional(), accelerator: z.string().max(40).optional() }),
  z.strictObject({ separator: z.literal(true) }),
]);
export type ContextMenuItem = z.infer<typeof ContextMenuItemSchema>;

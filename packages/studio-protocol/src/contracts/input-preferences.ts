export type InputConfirmationMode = "off" | "double" | "confirm";

export interface InputPreferences {
  "paste.largeMenuThreshold": number;
  /** Older Hosts and Runtime snapshots do not advertise automatic file imports. */
  "paste.autoFileThreshold"?: number;
  "tools.approvalKeys": "default" | "strict";
  "input.confirmClear": InputConfirmationMode;
  "input.confirmExit": InputConfirmationMode;
  "input.confirmInterrupt": boolean;
  "input.continueShortcuts"?: readonly string[];
}

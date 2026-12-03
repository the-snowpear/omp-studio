/** Native Windows operations provided by the composition root. */
export interface Win32PlatformServices {
  /** Resolves the current user's application data directory. */
  appDataDirectory(): Promise<string> | string;

  /** Creates an owner-only private endpoint and returns its opaque authority. */
  createCurrentUserOnlyEndpoint(profileDirectory: string): Promise<string> | string;

  /** Reveals a resource in the platform's file manager. */
  revealInExplorer(path: string): Promise<void> | void;

  /** Opens a URL whose scheme has been checked by the port. */
  openExternal(url: string): Promise<void> | void;
}

const PLATFORM_SERVICE_METHODS = [
  "appDataDirectory",
  "createCurrentUserOnlyEndpoint",
  "revealInExplorer",
  "openExternal",
] as const;

export function assertWin32PlatformServices(services: Win32PlatformServices): void {
  for (const method of PLATFORM_SERVICE_METHODS) {
    if (typeof services[method] !== "function") {
      throw new TypeError(`Win32PlatformServices is missing required method ${method}`);
    }
  }
}

export function assertNonEmptyString(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
}

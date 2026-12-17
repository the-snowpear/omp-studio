import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { desktopText } from "../desktop-language-shared.js";

/** Durable *identity*, never a route ID, proxy token or upstream credential.
 * A worker and its children inherit one owner for their entire lifetime. */
export class RemoteModelAccess {
  readonly path: string;
  readonly #owners: string;
  owner = "";
  managed = false;
  constructor(stateDirectory: string) {
    this.path = join(stateDirectory, "model-access.json");
    this.#owners = join(stateDirectory, "model-owners");
  }

  #file(sessionId: string) {
    return join(this.#owners, createHash("sha256").update(sessionId).digest("hex"));
  }

  async launch(sessionId: string | undefined, patchsetVersion: string) {
    // Older binaries cannot enforce a withdrawn direct address in a retained model.
    if (this.managed && Number(/^studio\.(\d+)$/u.exec(patchsetVersion)?.[1] ?? 0) < 39)
      throw new Error(
        desktopText("请更新远端 Runtime 以启用模型授权隔离", "Update the remote Runtime to enforce model permissions."),
      );
    const owner = sessionId
      ? await readFile(this.#file(sessionId), "utf8").catch(error => {
          if (error.code === "ENOENT") return "unowned";
          throw error;
        })
      : this.owner || "unowned";
    return { OMP_STUDIO_MODEL_ACCESS: this.path, OMP_STUDIO_MODEL_OWNER: owner };
  }

  async remember(sessionId: string, owner: string): Promise<void> {
    await mkdir(this.#owners, { recursive: true, mode: 0o700 });
    try {
      await writeFile(this.#file(sessionId), owner, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

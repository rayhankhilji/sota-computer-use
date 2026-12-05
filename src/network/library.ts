/** Induced API programs on disk, next to the UI habits, keyed by task template. */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { skillKey } from "../compiler/library.js";
import type { ApiProgram } from "./induce.js";

export class ApiLibrary {
  constructor(readonly dir: string) {}

  private path(key: string) {
    return join(this.dir, `${key}.json`);
  }

  async get(template: string): Promise<ApiProgram | undefined> {
    try {
      return JSON.parse(await readFile(this.path(skillKey(template)), "utf8")) as ApiProgram;
    } catch {
      return undefined;
    }
  }

  async save(p: ApiProgram): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.path(p.key), JSON.stringify(p, null, 2) + "\n");
  }

  async drop(template: string): Promise<void> {
    await rm(this.path(skillKey(template)), { force: true });
  }
}

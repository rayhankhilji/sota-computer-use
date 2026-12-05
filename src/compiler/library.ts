/**
 * The habit library: compiled skills on disk, keyed by task template.
 *
 * Today this is per-machine. The same structure shared across agents is the
 * "affordance graph" from the design notes: every solved task makes the same
 * task cheaper for everyone.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Skill } from "./skill.js";

export function skillKey(template: string): string {
  const slug = template
    .toLowerCase()
    .replace(/\{\w+\}/g, "x")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  const hash = createHash("sha1").update(template).digest("hex").slice(0, 8);
  return `${slug}-${hash}`;
}

export class SkillLibrary {
  constructor(readonly dir: string) {}

  private path(key: string) {
    return join(this.dir, `${key}.json`);
  }

  async get(template: string): Promise<Skill | undefined> {
    try {
      return JSON.parse(await readFile(this.path(skillKey(template)), "utf8")) as Skill;
    } catch {
      return undefined;
    }
  }

  async save(skill: Skill): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.path(skill.key), JSON.stringify(skill, null, 2) + "\n");
  }

  async list(): Promise<Skill[]> {
    try {
      const files = (await readdir(this.dir)).filter((f) => f.endsWith(".json"));
      return Promise.all(files.map(async (f) => JSON.parse(await readFile(join(this.dir, f), "utf8")) as Skill));
    } catch {
      return [];
    }
  }
}

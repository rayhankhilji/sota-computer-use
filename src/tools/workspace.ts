/**
 * The agent's desk: files it writes as deliverables (tables, reports, logs)
 * and as working memory that survives context compaction.
 */
import { mkdir, readdir, readFile, stat, writeFile, appendFile } from "node:fs/promises";
import { dirname, join, normalize, relative } from "node:path";
import { tool, type ToolOutcome, type ToolProvider } from "./host.js";

const MAX_READ = 20000;

export class Workspace implements ToolProvider {
  readonly tools = [
    tool("write_file", "Create or overwrite a file in your workspace (deliverables such as .md reports, .csv tables, .json data; or working notes). Returns the path and size.", { path: { type: "string", description: "Relative path, e.g. report.md or data/listings.csv" }, content: { type: "string" } }, ["path", "content"]),
    tool("append_file", "Append text to a workspace file (creates it if missing). Use it to log findings as you go, e.g. one CSV row per item.", { path: { type: "string" }, content: { type: "string" } }, ["path", "content"]),
    tool("read_file", "Read a workspace file back (first 20000 characters, or a line range).", { path: { type: "string" }, from_line: { type: "integer", description: "1-based first line; 1 for the start" }, max_lines: { type: "integer", description: "0 for as many as fit" } }, ["path", "from_line", "max_lines"]),
    tool("list_files", "List workspace files with sizes.", {}, []),
  ];
  readonly guidance = `WORKSPACE: write_file / append_file / read_file / list_files keep files in your workspace. Deliverables the user asks for (tables, workbooks, reports, logs) go there as files: CSV for tables and workbooks (one file per sheet), Markdown for reports. Files are handed to the user with your final answer.`;

  constructor(readonly dir: string) {}

  private resolve(p: string): string {
    const full = normalize(join(this.dir, p));
    if (relative(this.dir, full).startsWith("..")) throw new Error("path must stay inside the workspace");
    return full;
  }

  async run(name: string, input: Record<string, unknown>): Promise<ToolOutcome> {
    if (name === "list_files") return { output: (await this.list()).map((f) => `${f.path} (${f.size} bytes)`).join("\n") || "(empty)" };
    const path = this.resolve(String(input.path ?? ""));
    if (name === "read_file") {
      const lines = (await readFile(path, "utf8")).split("\n");
      const from = Math.max(1, Number(input.from_line ?? 1));
      const max = Number(input.max_lines ?? 0) || lines.length;
      let out = lines.slice(from - 1, from - 1 + max).join("\n");
      if (out.length > MAX_READ) out = out.slice(0, MAX_READ) + `\n[... truncated; read from a later line]`;
      return { output: `${String(input.path)} lines ${from}-${Math.min(lines.length, from - 1 + max)} of ${lines.length}:\n${out}` };
    }
    await mkdir(dirname(path), { recursive: true });
    const content = String(input.content ?? "");
    if (name === "write_file") await writeFile(path, content);
    else await appendFile(path, content.endsWith("\n") ? content : content + "\n");
    const size = (await stat(path)).size;
    return { output: `${name === "write_file" ? "wrote" : "appended to"} ${String(input.path)} (${size} bytes)` };
  }

  async list(): Promise<{ path: string; size: number }[]> {
    const out: { path: string; size: number }[] = [];
    const walk = async (d: string) => {
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
        const full = join(d, e.name);
        if (e.isDirectory()) await walk(full);
        else out.push({ path: relative(this.dir, full), size: (await stat(full)).size });
      }
    };
    await walk(this.dir);
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }
}

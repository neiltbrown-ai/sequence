/**
 * Shared helpers for scripts that load PRIVATE content into Supabase from
 * gitignored local files. The repo is public: these scripts refuse any input
 * inside the repo that git would track.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";
import { execFileSync } from "child_process";
import { resolve, relative } from "path";

export function loadEnvFile(path: string) {
  try {
    for (const line of readFileSync(path, "utf-8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const i = t.indexOf("=");
      if (i === -1) continue;
      const key = t.slice(0, i).trim();
      let val = t.slice(i + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = val;
    }
  } catch {
    // missing file is fine
  }
}

export function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

/** Refuse a path inside the repo unless git ignores it. Paths outside the repo are fine. */
export function assertNotTracked(file: string) {
  const abs = resolve(file);
  const rel = relative(process.cwd(), abs);
  if (rel.startsWith("..")) return;
  try {
    execFileSync("git", ["check-ignore", "-q", rel], { stdio: "ignore" });
  } catch {
    fail(`${rel} is inside the repo and NOT gitignored. The repo is public — move it to .review-content/.`);
  }
}

export function readJson<T>(file: string): T {
  assertNotTracked(file);
  try {
    return JSON.parse(readFileSync(file, "utf-8")) as T;
  } catch (e) {
    fail(`Could not read ${file}: ${(e as Error).message}`);
  }
}

export function serviceClient(): SupabaseClient {
  loadEnvFile(".env.local");
  loadEnvFile(".env");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) fail("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

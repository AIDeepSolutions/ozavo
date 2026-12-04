// Prova de atualização: schema anterior com dados, depois só a migration do t817.
// Usa o Postgres dos testes de banco (TEST_MIGRATION_DATABASE_URL, que "pnpm test:db" prepara) e
// cria nele um banco próprio, com nome aleatório, que só ele apaga no fim.
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createDb } from "../src/db";
import { runMigrations } from "../src/migrate";

const NEW = "20261204T150000_perfis_escola_e_planos.sql";

function ownerUrl(): string {
  const value = process.env.TEST_MIGRATION_DATABASE_URL;
  if (!value) throw new Error('TEST_MIGRATION_DATABASE_URL is not set: database tests run through "pnpm test:db" (scripts/test-db-setup.ts)');
  return value;
}

it("upgrades a populated database without changing existing rows", async () => {
  const name = `t817_upgrade_${randomBytes(6).toString("hex")}`;
  const admin = createDb(ownerUrl());
  const target = new URL(ownerUrl());
  target.pathname = `/${name}`;
  const old = mkdtempSync(path.join(tmpdir(), "t817-old-"));
  await admin.pool.query(`create database ${name}`);
  const db = createDb(target.toString());
  try {
    const source = path.resolve("db/migrations");
    // O "antes" é tudo o que veio antes desta migration (as mais novas também ficam de fora).
    for (const file of readdirSync(source)) if (file.endsWith(".sql") && file < NEW) copyFileSync(path.join(source, file), path.join(old, file));
    await runMigrations(db, old);
    await db.pool.query("insert into organizations (id, name) values ('00000000-0000-4000-8000-000000000001', 'antiga')");
    for (const role of ["owner", "admin", "operator"]) {
      await db.pool.query("insert into users (organization_id, email, name, password_hash, role) values ('00000000-0000-4000-8000-000000000001', $1, 'x', 'h', $2)", [`${role}@example.test`, role]);
    }
    await db.pool.query("insert into plan_subscriptions (organization_id, plan, monthly_price_cents, included_minutes, max_concurrent_calls, cycle_started_on, updated_at) values ('00000000-0000-4000-8000-000000000001', 'pro', 99700, 750, 3, '2026-03-01', '2026-03-01')");
    const before = (await db.pool.query("select role, platform_role, disabled_at from users order by role")).rows;
    const plan = (await db.pool.query("select * from plan_subscriptions")).rows[0];
    await runMigrations(db, source);
    expect((await db.pool.query("select role, platform_role, disabled_at from users order by role")).rows).toEqual(before);
    expect((await db.pool.query("select * from plan_subscriptions")).rows[0]).toEqual({ ...plan, included_text_credits: null, included_sends: null, max_users: null });
    await expect(db.pool.query("update users set role = 'intruder'")).rejects.toThrow(/users_role_check/);
  } finally {
    await db.close();
    await admin.pool.query(`drop database if exists ${name}`);
    await admin.close();
    rmSync(old, { recursive: true, force: true });
  }
});

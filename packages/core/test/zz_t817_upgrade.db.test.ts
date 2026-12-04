// Prova de atualização: schema anterior com dados, depois só a migration do t817.
import { copyFileSync, mkdirSync, readdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createDb } from "../src/db";
import { runMigrations } from "../src/migrate";

const NEW = "20261204T150000_perfis_escola_e_planos.sql";
it("upgrades a populated database without changing existing rows", async () => {
  const admin = createDb("postgres://postgres@127.0.0.1:55817/postgres");
  await admin.pool.query("drop database if exists t817_upgrade");
  await admin.pool.query("create database t817_upgrade");
  const db = createDb("postgres://postgres@127.0.0.1:55817/t817_upgrade");
  const source = path.resolve("db/migrations");
  const old = mkdtempSync(path.join(tmpdir(), "t817-old-"));
  mkdirSync(old, { recursive: true });
  for (const file of readdirSync(source)) if (file !== NEW) copyFileSync(path.join(source, file), path.join(old, file));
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
  await db.close();
  await admin.close();
});

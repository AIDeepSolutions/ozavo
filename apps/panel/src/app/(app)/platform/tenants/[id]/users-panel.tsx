"use client";

import { useState, type FormEvent } from "react";
import enCommon from "../../../../../i18n/en/common";
import esCommon from "../../../../../i18n/es/common";
import { fill } from "../../../../../i18n/locales";
import ptBRCommon from "../../../../../i18n/pt-BR/common";
import { useDict, useLocale } from "../../../../../i18n/provider";
import { api, useApi } from "../../../../../ui/api";
import { formatDateTime } from "../../../../../ui/format";
import { Badge, Button, Field, Notice, Panel, Select, Skeleton, TextInput } from "../../../../../ui/kit";
import type { Role } from "../../../../../ui/types";
import { InviteLinkCard, LoadFailure, useTenantsDict, useTenantsError } from "../shared";

const ROLES: readonly Role[] = ["owner", "admin", "operator", "manager", "attendant", "finance", "auditor", "commercial"];

interface Person {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
}
interface Invite {
  id: string;
  name: string;
  email: string;
  role: Role;
  expiresAt: string;
  expired: boolean;
}
interface Team {
  users: Person[];
  invites: Invite[];
}
interface Link {
  title: string;
  link: string;
  expiresAt: string;
}

/** Equipe da empresa pela plataforma: listar, convidar com papel, mudar papel, desativar e reativar. */
export function UsersPanel({ tenantId }: { tenantId: string }) {
  const t = useTenantsDict();
  const roles = useDict(ptBRCommon, enCommon, esCommon).roles;
  const cancel = useDict(ptBRCommon, enCommon, esCommon).actions.cancel;
  const locale = useLocale();
  const errorText = useTenantsError();
  const team = useApi<Team>(`/platform/tenants/${tenantId}/users`);
  const [form, setForm] = useState({ name: "", email: "", role: "operator" as Role });
  const [link, setLink] = useState<Link | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = (job: () => Promise<void>): void => {
    setBusy(true);
    setError("");
    void job()
      .then(() => team.reload(), (failure: unknown) => setError(errorText(failure)))
      .finally(() => setBusy(false));
  };
  const invite = (event: FormEvent): void => {
    event.preventDefault();
    run(async () => {
      const made = await api<{ link: string; expiresAt: string }>(`/platform/tenants/${tenantId}/users`, { body: form });
      setLink({ title: t.team.createdTitle, link: made.link, expiresAt: made.expiresAt });
      setForm({ name: "", email: "", role: form.role });
    });
  };
  const change = (person: Person, body: { role?: Role; disabled?: boolean }): void =>
    run(async () => {
      await api(`/platform/tenants/${tenantId}/users/${person.id}`, { method: "PATCH", body });
      setConfirming(null);
    });
  const renew = (item: Invite): void =>
    run(async () => {
      const made = await api<{ link: string; expiresAt: string }>(`/platform/tenants/${tenantId}/invites/${item.id}`, { method: "POST" });
      setLink({ title: t.team.renewedTitle, link: made.link, expiresAt: made.expiresAt });
    });

  if (team.error && !team.data) return <LoadFailure error={team.error} />;
  if (!team.data) return <Skeleton lines={3} />;
  return (
    <Panel title={t.team.title} description={t.team.lead}>
      <div className="grid gap-6">
        {link ? <InviteLinkCard title={link.title} link={link.link} expiresAt={link.expiresAt} /> : null}
        {team.data.users.length === 0 ? <p className="text-muted">{t.team.empty}</p> : null}
        <ul className="grid gap-3">
          {team.data.users.map((person) => (
            <li key={person.id} className="grid gap-2 border-b border-line pb-3 last:border-b-0">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span className="grid">
                  <span className="font-bold">{person.name}</span>
                  <span className="data text-[0.87rem] text-muted">{person.email}</span>
                </span>
                <Badge tone={person.active ? "ok" : "neutral"}>{person.active ? t.team.active : t.team.inactive}</Badge>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <Field label={fill(t.team.changeRole, { name: person.name })}>
                  <Select value={person.role} disabled={busy} onChange={(event) => change(person, { role: event.target.value as Role })}>
                    {ROLES.map((role) => (
                      <option key={role} value={role}>
                        {roles[role]}
                      </option>
                    ))}
                  </Select>
                </Field>
                {person.active && confirming !== person.id ? (
                  <Button variant="danger" onClick={() => setConfirming(person.id)}>
                    {t.team.disable}
                  </Button>
                ) : null}
                {!person.active ? (
                  <Button variant="secondary" busy={busy} onClick={() => change(person, { disabled: false })}>
                    {t.team.enable}
                  </Button>
                ) : null}
              </div>
              {confirming === person.id ? (
                <Notice tone="fail">
                  <p>{fill(t.team.disableConfirm, { name: person.name })}</p>
                  <div className="mt-1 flex flex-wrap gap-2">
                    <Button variant="danger" busy={busy} onClick={() => change(person, { disabled: true })}>
                      {fill(t.team.disableYes, { name: person.name })}
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirming(null)}>
                      {cancel}
                    </Button>
                  </div>
                </Notice>
              ) : null}
            </li>
          ))}
        </ul>
        <div className="grid gap-2">
          <h3 className="font-bold">{t.team.invites}</h3>
          {team.data.invites.length === 0 ? <p className="text-muted">{t.team.noInvites}</p> : null}
          {team.data.invites.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span>
                {item.name} <span className="data text-[0.87rem] text-muted">{item.email}</span> <Badge>{roles[item.role]}</Badge>
              </span>
              <span className="flex flex-wrap items-center gap-3">
                <span className={`text-[0.87rem] ${item.expired ? "text-fail" : "text-muted"}`}>{fill(item.expired ? t.team.inviteExpired : t.team.inviteValid, { date: formatDateTime(item.expiresAt, locale) })}</span>
                <Button variant="secondary" busy={busy} onClick={() => renew(item)}>
                  {t.team.renew}
                </Button>
              </span>
            </div>
          ))}
        </div>
        <form onSubmit={invite} className="grid gap-3 md:grid-cols-[1fr_1fr_auto_auto] md:items-end">
          <Field label={t.team.name}>
            <TextInput required maxLength={120} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </Field>
          <Field label={t.team.email}>
            <TextInput required type="email" maxLength={320} value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />
          </Field>
          <Field label={t.team.role}>
            <Select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value as Role })}>
              {ROLES.map((role) => (
                <option key={role} value={role}>
                  {roles[role]}
                </option>
              ))}
            </Select>
          </Field>
          <Button type="submit" variant="primary" busy={busy}>
            {t.team.send}
          </Button>
        </form>
        {error ? <Notice tone="fail">{error}</Notice> : null}
      </div>
    </Panel>
  );
}

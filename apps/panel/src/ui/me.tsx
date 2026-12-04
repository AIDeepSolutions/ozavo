"use client";

import { isStaffRole, roleAllows, type Capability } from "@ozavo/core/profiles";
import { createContext, useContext } from "react";
import type { Me } from "./types";

export const MeContext = createContext<Me | null>(null);

/** Se quem está na tela pode alterar configuração. A API confere de novo; isto só evita o botão que falharia. */
export const useCanConfigure = (): boolean => {
  const role = useContext(MeContext)?.role;
  return role === "owner" || role === "admin";
};

/** Como `useCanConfigure`, e também o perfil da escola que tem a capacidade. */
export const useCan = (capability: Capability): boolean => {
  const role = useContext(MeContext)?.role;
  const configures = useCanConfigure();
  return configures || (role !== undefined && !isStaffRole(role) && roleAllows(role, capability));
};

/** Quem está na tela, para as regras que dependem do papel (o que oferecer na tela de equipe). */
export const useMe = (): Me | null => useContext(MeContext);

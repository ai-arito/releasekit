import { createContext, useContext, useEffect, useState } from "react";
import { api, errorMessage } from "./api";
import type { PreviousAuthenticationMethod } from "./auth-methods";

export type AuthProviders = {
  passkey: boolean;
  google: boolean;
  discord: boolean;
  github: boolean;
  email: boolean;
  previousMethod: PreviousAuthenticationMethod | null;
};

export const AuthProvidersRequest = createContext<Promise<AuthProviders> | null>(null);

export function useAuthProviders(): {
  providers: AuthProviders | null;
  providerError: string | null;
} {
  const request = useContext(AuthProvidersRequest);
  const [providers, setProviders] = useState<AuthProviders | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (request ?? api<AuthProviders>("/auth/providers"))
      .then((result) => {
        if (active) setProviders(result);
      })
      .catch((error) => {
        if (active) setProviderError(errorMessage(error));
      });
    return () => { active = false; };
  }, [request]);

  return { providers, providerError };
}

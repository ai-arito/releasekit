export const oauthProviders = ["google", "discord", "github"] as const;

export type OAuthProviderName = typeof oauthProviders[number];

export const providerNames: Record<OAuthProviderName, string> = {
  google: "Google",
  discord: "Discord",
  github: "GitHub",
};

export const authenticationMethods = ["passkey", ...oauthProviders] as const;

export type AuthenticationMethod = typeof authenticationMethods[number];

export type PreviousAuthenticationMethod = AuthenticationMethod | "email";

export function authenticationMethodOrder(
  firstMethod: AuthenticationMethod,
): AuthenticationMethod[] {
  return [firstMethod, ...authenticationMethods.filter((method) => method !== firstMethod)];
}

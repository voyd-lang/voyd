/** Trusted host service. The HTTP adapter supplies the request context.
 * The guest controls only the operation arguments, never the transport. */
export type AuthService = {
  handle(input: AuthRequest): Promise<AuthResponse>;
};

export type AuthRequest = {
  action: string;
  payload: Record<string, unknown>;
  registration?: string;
  mfa?: string;
  method: string;
  path: string;
  cookie?: string;
  origin?: string;
  csrf?: string;
  fetch_site?: string;
};

export type AuthResponse = {
  result: unknown;
  cookies?: string[];
  redirect?: string;
};

import {
  createHash,
  randomBytes,
  timingSafeEqual,
  X509Certificate,
} from "node:crypto";
import { request } from "node:https";
import { grant } from "@voyd-lang/js-host";
import type * as Client from "openid-client";
import type { RequestInfo } from "../web/scope.js";
import { decode, derive, seal, unseal, validText } from "./crypto.js";
import { OpenId, type OpenIdHandlers } from "./operations.generated.js";
import { fail, ok } from "./result.js";

/** Pinned confidential clients. Install with requestGrants, never globally. */
export function oidcGrants(key: string, providers: readonly OidcProvider[]) {
  const secret = derive(key, "oidc");
  const configured = new Map<string, Provider>();
  const redirects = new Set<string>();
  if (!Array.isArray(providers) || !providers.length)
    throw new TypeError("Expected OIDC providers");
  for (const value of providers) {
    const provider = validate(value);
    if (configured.has(provider.name) || redirects.has(provider.redirectUri))
      throw new TypeError("OIDC names and redirect URIs must be unique");
    configured.set(provider.name, provider);
    redirects.add(provider.redirectUri);
  }

  return ({ path, signal, navigation }: RequestInfo) => {
    function resolve(name: string) {
      const provider = configured.get(name);
      if (
        provider &&
        navigation &&
        navigation.origin === provider.origin &&
        navigation.allowed(provider.cookie) &&
        !signal.aborted
      )
        return provider;
    }

    function checked(name: string, response: Callback) {
      const provider = resolve(name);
      if (!provider || !navigation?.get || provider.path !== path) return;
      if (matches({ secret, response, provider, navigation })) return provider;
    }

    const handlers: OpenIdHandlers = {
      prepare(name, callback) {
        const provider = resolve(name);
        if (!provider || !navigation?.get || callback !== provider.path)
          return fail("Forbidden");
        try {
          const random = () => randomBytes(32).toString("base64url");
          const flow: Pending = {
            started: Date.now(),
            state: random(),
            nonce: random(),
            verifier: random(),
          };
          const previous = browserState(secret, provider, navigation);
          const raw = Buffer.from(JSON.stringify(flow));
          try {
            return ok({
              state: flow.state,
              ...(previous && { previous }),
              sealed: seal(secret, provider.binding, raw),
            });
          } finally {
            raw.fill(0);
          }
        } catch {
          return fail("Unavailable");
        }
      },
      async navigate(name, encrypted) {
        const provider = resolve(name);
        if (!provider || !navigation?.get) return fail("Forbidden");
        const flow = opened(secret, provider, encrypted);
        if (!flow) return fail("InvalidRecord");
        try {
          const client = await import("openid-client");
          const config = configuration(client, provider);
          const url = client.buildAuthorizationUrl(config, {
            redirect_uri: provider.redirectUri,
            response_type: "code",
            scope: "openid",
            max_age: "300",
            state: flow.state,
            nonce: flow.nonce,
            code_challenge_method: "S256",
            code_challenge: await client.calculatePKCECodeChallenge(
              flow.verifier,
            ),
          });
          if (signal.aborted) return fail("Cancelled");
          return navigation.begin({
            name: provider.cookie,
            value: seal(
              secret,
              provider.binding + "\0browser",
              Buffer.from(flow.state),
            ),
            age: 300,
            destination: url.href,
          })
            ? ok({})
            : fail("Forbidden");
        } catch {
          return fail("Unavailable");
        }
      },
      check(name, response) {
        return checked(name, response) ? ok({}) : fail("Rejected");
      },
      cancel(name) {
        const provider = resolve(name);
        if (!provider || !navigation || navigation.get)
          return fail("Forbidden");
        const state = browserState(secret, provider, navigation);
        if (!navigation.cancel(provider.cookie)) return fail("Forbidden");
        return state
          ? ok({ $variant: "Some" as const, value: state })
          : ok({ $variant: "None" as const });
      },
      async redeem(name, encrypted, response) {
        const provider = checked(name, response);
        if (
          !provider ||
          !navigation ||
          response.error !== undefined ||
          !response.code
        )
          return fail("Rejected");
        const flow = opened(secret, provider, encrypted);
        if (!flow || flow.state !== response.state) return fail("Rejected");
        let unavailable = false;
        try {
          const client = await import("openid-client");
          const config = configuration(client, provider);
          config[client.customFetch] = async (url, options) => {
            try {
              return await exchange({ provider, signal, url, options });
            } catch {
              unavailable = true;
              throw new Error("Provider unavailable");
            }
          };
          const url = new URL(provider.redirectUri);
          url.searchParams.set("code", response.code);
          url.searchParams.set("state", response.state);
          if (response.iss !== undefined)
            url.searchParams.set("iss", response.iss);
          const tokens = await client.authorizationCodeGrant(config, url, {
            expectedState: flow.state,
            expectedNonce: flow.nonce,
            pkceCodeVerifier: flow.verifier,
            maxAge: 300,
            idTokenExpected: true,
          });
          const claims = verified(tokens, provider, flow);
          if (!claims) return fail("Rejected");
          if (signal.aborted) return fail("Cancelled");
          if (!navigation.verified(provider.cookie)) return fail("Forbidden");
          return ok(claims);
        } catch {
          return fail(
            signal.aborted
              ? "Cancelled"
              : unavailable
                ? "Unavailable"
                : "Rejected",
          );
        }
      },
    };
    return [grant.capability(OpenId, handlers)] as const;
  };
}

export type OidcProvider = {
  name: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  authorizationUrl: string;
  tokenUrl: string;
  jwksUrl: string;
  redirectUri: string;
  /** Private trust root for a private HTTPS issuer. */
  caPem?: string;
};

type Provider = OidcProvider & {
  origin: string;
  path: string;
  cookie: string;
  binding: string;
};
type Callback = Parameters<OpenIdHandlers["check"]>[1];
type Pending = {
  started: number;
  state: string;
  nonce: string;
  verifier: string;
};

function validate(value: OidcProvider): Provider {
  const fields = [
    "name",
    "issuer",
    "clientId",
    "clientSecret",
    "authorizationUrl",
    "tokenUrl",
    "jwksUrl",
    "redirectUri",
  ];
  const invalid = () => new TypeError("Invalid OIDC configuration");
  if (
    !value ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Object.keys(value).some((k) => k !== "caPem" && !fields.includes(k)) ||
    fields.some((k) => !Object.hasOwn(value, k)) ||
    Object.values(value).some((s) => typeof s !== "string") ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(value.name) ||
    !validText(value.clientId, 256) ||
    !validText(value.clientSecret, 4096)
  )
    throw invalid();
  const provider = { ...value };
  if (provider.caPem !== undefined) {
    if (
      provider.caPem.length > 16384 ||
      !new X509Certificate(provider.caPem).ca
    )
      throw invalid();
  }
  function endpoint(raw: string, kind?: "redirect" | "issuer") {
    const url = new URL(raw);
    if (
      !validText(raw, 2048) ||
      url.username ||
      url.password ||
      raw.includes("?") ||
      raw.includes("#") ||
      (raw !== url.href && !(kind === "issuer" && raw === url.origin)) ||
      (url.protocol !== "https:" &&
        !(
          kind === "redirect" &&
          url.protocol === "http:" &&
          url.hostname === "localhost"
        ))
    )
      throw invalid();
    return url;
  }
  endpoint(provider.issuer, "issuer");
  endpoint(provider.authorizationUrl);
  endpoint(provider.tokenUrl);
  endpoint(provider.jwksUrl);
  const { origin, pathname: path } = endpoint(provider.redirectUri, "redirect");
  if (
    !/^\/[a-zA-Z0-9._~/-]*$/.test(path) ||
    path.includes("//") ||
    (path !== "/" && path.endsWith("/"))
  )
    throw invalid();
  const binding = [
    provider.name,
    provider.issuer,
    provider.clientId,
    provider.authorizationUrl,
    provider.tokenUrl,
    provider.jwksUrl,
    provider.redirectUri,
  ].join("\0");
  return {
    ...provider,
    origin,
    path,
    cookie: "__Host-" + provider.name + "-oidc",
    binding,
  };
}

function opened(
  key: Buffer,
  provider: Provider,
  encrypted: string,
): Pending | undefined {
  const raw = unseal(key, provider.binding, encrypted);
  if (!raw) return;
  try {
    const flow: Pending = JSON.parse(raw.toString());
    const age = Date.now() - flow.started;
    if (age >= 0 && age < 300000) return flow;
  } catch {
    return;
  } finally {
    raw.fill(0);
  }
}

function browserState(
  secret: Buffer,
  provider: Provider,
  navigation: NonNullable<RequestInfo["navigation"]>,
) {
  const cookie = navigation.read(provider.cookie);
  if (!cookie) return;
  const state = unseal(
    secret,
    provider.binding + "\0browser",
    cookie,
    43,
  )?.toString();
  if (state && decode(state, 32)) return state;
}

function matches({
  secret,
  response,
  provider,
  navigation,
}: {
  secret: Buffer;
  response: Callback;
  provider: Provider;
  navigation: NonNullable<RequestInfo["navigation"]>;
}) {
  try {
    const browser = browserState(secret, provider, navigation);
    if (
      !browser ||
      !decode(response.state, 32) ||
      !timingSafeEqual(Buffer.from(browser), Buffer.from(response.state))
    )
      return false;
    return (
      (response.code === undefined) !== (response.error === undefined) &&
      validText(response.code ?? response.error ?? "", 4096) &&
      (response.iss === undefined || response.iss === provider.issuer) &&
      navigation.parameter("state") === response.state &&
      navigation.parameter("code") === response.code &&
      navigation.parameter("error") === response.error &&
      navigation.parameter("iss") === response.iss &&
      navigation.parameter("access_token") === undefined &&
      navigation.parameter("id_token") === undefined &&
      navigation.parameter("response") === undefined
    );
  } catch {
    return false;
  }
}

function configuration(client: typeof Client, provider: Provider) {
  const config = new client.Configuration(
    {
      issuer: provider.issuer,
      authorization_endpoint: provider.authorizationUrl,
      token_endpoint: provider.tokenUrl,
      jwks_uri: provider.jwksUrl,
    },
    provider.clientId,
    {
      id_token_signed_response_alg: "RS256",
      [client.clockTolerance]: 30,
    },
    client.ClientSecretBasic(provider.clientSecret),
  );
  // Code flow normally trusts the token endpoint's TLS alone. Always verify
  // the ID token's JWS against the pinned JWKS endpoint as well.
  client.enableNonRepudiationChecks(config);
  config.timeout = 10;
  return config;
}

/** No discovery, redirection, content inflation, cookies or ambient proxies. */
async function exchange({
  provider,
  signal,
  url,
  options,
}: {
  provider: Provider;
  signal: AbortSignal;
  url: string;
  options: Client.CustomFetchOptions;
}) {
  const post = options.method === "POST" && url === provider.tokenUrl;
  const get = options.method === "GET" && url === provider.jwksUrl;
  if (!post && !get) throw new Error("Unexpected OIDC endpoint");
  const controller = AbortSignal.any([
    signal,
    AbortSignal.timeout(10000),
    ...(options.signal ? [options.signal] : []),
  ]);
  const body = post ? String(options.body) : undefined;
  controller.throwIfAborted();
  const reply = await new Promise<import("node:http").IncomingMessage>(
    (resolve, reject) => {
      const req = request(
        url,
        {
          method: options.method,
          headers: options.headers,
          signal: controller,
          agent: false,
          ca: provider.caPem,
          rejectUnauthorized: true,
        },
        resolve,
      );
      req.once("error", reject);
      req.end(body);
    },
  );
  try {
    if (reply.statusCode !== 200 && !(post && reply.statusCode === 400))
      throw new Error("OIDC endpoint rejected the request");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of reply) {
      size += chunk.length;
      if (size > 1048576) throw new Error("OIDC response too large");
      chunks.push(chunk);
    }
    return new Response(Buffer.concat(chunks), {
      status: reply.statusCode,
      headers: { "content-type": reply.headers["content-type"] ?? "" },
    });
  } finally {
    reply.destroy();
  }
}

// Keep the accepted profile identical across the Node and native adapters.
function verified(
  tokens: Client.TokenEndpointResponse & Client.TokenEndpointResponseHelpers,
  provider: Provider,
  flow: Pending,
) {
  const claims = tokens.claims();
  if (!claims) return;
  const {
    sub,
    iss,
    aud,
    azp,
    iat,
    exp,
    nbf,
    auth_time,
    acr,
    amr = [],
    at_hash,
  } = claims;
  const now = Math.floor(Date.now() / 1000);
  const second = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  if (
    now * 1000 >= flow.started + 300000 ||
    !second(iat) ||
    iat < Math.floor(flow.started / 1000) - 30 ||
    iat > now + 30 ||
    !second(exp) ||
    exp <= now ||
    exp <= iat ||
    (nbf !== undefined && (!second(nbf) || nbf > now + 30)) ||
    !second(auth_time) ||
    auth_time < now - 300 ||
    auth_time > iat + 30 ||
    auth_time > now + 30 ||
    iss !== provider.issuer ||
    (azp !== undefined && azp !== provider.clientId) ||
    !(
      aud === provider.clientId ||
      (Array.isArray(aud) && aud.length === 1 && aud[0] === provider.clientId)
    ) ||
    typeof sub !== "string" ||
    !/^[\x21-\x7e]{1,255}$/.test(sub) ||
    (acr !== undefined && (typeof acr !== "string" || !validText(acr, 256))) ||
    !Array.isArray(amr) ||
    amr.length > 64 ||
    amr.some((s) => typeof s !== "string" || !validText(s, 256)) ||
    (at_hash !== undefined &&
      at_hash !==
        createHash("sha256")
          .update(tokens.access_token)
          .digest()
          .subarray(0, 16)
          .toString("base64url"))
  )
    return;
  const lookup_key = createHash("sha256")
    .update("voyd.auth.identity.v2\0")
    .update(iss)
    .update("\0")
    .update(sub)
    .digest("base64url");
  return {
    issuer: iss,
    subject: sub,
    lookup_key,
    auth_time_ms: BigInt(auth_time) * 1000n,
    ...(acr !== undefined && { acr }),
    amr: amr.map(String),
  };
}

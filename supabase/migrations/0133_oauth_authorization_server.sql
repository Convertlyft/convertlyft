create table if not exists oauth_clients (
  client_id                  text primary key,
  client_name                text not null,
  redirect_uris              text[] not null,
  grant_types                text[] not null,
  response_types             text[] not null,
  token_endpoint_auth_method text not null,
  scope                      text,
  client_uri                 text,
  software_id                text,
  software_version           text,
  created_at                 timestamptz not null default now(),
  last_registered_at         timestamptz not null default now()
);

comment on table oauth_clients is
  'RFC 7591 dynamically registered MCP clients. Public clients only -- there is no client_secret column because no registration here has one; PKCE is what binds a token exchange to the client that started it.';
comment on column oauth_clients.client_id is
  'Derived from a digest of the registration, not random: an identical re-registration upserts this row rather than adding one, which is what keeps an unauthenticated endpoint from being an unbounded row source.';
comment on column oauth_clients.last_registered_at is
  'The most recent time this exact registration was presented. A sweep of clients that have neither registered nor been used in a long time belongs with the other crons; this column is what such a sweep would read.';

create table if not exists oauth_authorization_codes (
  code_hash       text primary key,
  client_id       text not null references oauth_clients(client_id) on delete cascade,
  workspace_id    uuid not null references workspaces(id) on delete cascade,
  user_id         uuid not null references auth.users(id) on delete cascade,
  scopes          text[] not null,
  redirect_uri    text not null,
  code_challenge  text not null,
  resource        text,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,
  redeemed_at     timestamptz,
  issued_token_id uuid references api_tokens(id) on delete set null
);

comment on table oauth_authorization_codes is
  'One-time authorization codes. Rows are created only after a signed-in member presses Allow, so this table is not reachable by an anonymous caller.';
comment on column oauth_authorization_codes.code_hash is
  'sha256 of the code. The plaintext exists once, in the redirect this server issues, exactly as a minted token does.';
comment on column oauth_authorization_codes.code_challenge is
  'The S256 challenge from the authorization request. `plain` is refused at the authorization endpoint, so this column can only ever hold an S256 value.';
comment on column oauth_authorization_codes.issued_token_id is
  'The api_tokens row this code minted. Present so that presenting a redeemed code a second time can revoke what the first presentation issued -- OAuth 2.1 treats code replay as a compromised code.';

create index if not exists oauth_authorization_codes_expiry_idx
  on oauth_authorization_codes (expires_at);

/**
 * TLS FOR EVERY POSTGRES CONNECTION (CVL-SEC-01, external audit 2026-10-12).
 *
 * The Supabase pooler's chain ends at "Supabase Root 2021 CA", which no public
 * trust store holds. Measured on aws-0-eu-central-1.pooler.supabase.com, both
 * ports: `ssl: {}` fails SELF_SIGNED_CERT_IN_CHAIN, turning verification off
 * accepts any certificate, and a client with no ssl option connects in
 * PLAINTEXT — which is what every Railway cron did until this file existed. So the root is pinned here, and verification (chain + hostname)
 * stays on.
 *
 * Source: https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
 * (the dashboard's "Download certificate"), byte-identical to the root the
 * pooler itself sends. SHA-256 80:70:25:AD…E6:CA:FA, expires 2031-04-26.
 * apps/web/supabase-ca.mjs and staging/api/_lib/supabase-ca.mjs carry copies
 * for the two deploy units that cannot import this package;
 * packages/db/tests/supabase-tls.test.ts keeps all three identical.
 */
export const SUPABASE_ROOT_CA = `-----BEGIN CERTIFICATE-----
MIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL
BQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l
dyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh
c2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow
azELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD
YXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug
Um9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW
QyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q
DmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2
GtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi
cvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4
O4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt
NaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX
uXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt
aUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU
tVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b
VW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6
jB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx
Cea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2
CMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P
o/bKiIz+Fq8=
-----END CERTIFICATE-----
`;

/** The pg `ssl` option for a Supabase connection. */
export const SUPABASE_SSL = { ca: SUPABASE_ROOT_CA };

/**
 * `SUPABASE_SSL` for a Supabase host, otherwise undefined (pg then honours
 * PGSSLMODE, so a local Postgres keeps working). Note pg lets an `sslmode` in
 * the URL override this option; no Convertlyft URL carries one (checked on
 * Railway 2026-10-12).
 */
export function pgSsl(connectionString: string): typeof SUPABASE_SSL | undefined {
  try {
    return /\.supabase\.(com|co)$/.test(new URL(connectionString).hostname) ? SUPABASE_SSL : undefined;
  } catch {
    return undefined;
  }
}

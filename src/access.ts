import { createRemoteJWKSet, jwtVerify } from "jose";

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
let jwksTeam: string | undefined;

/**
 * Cloudflare Access が付けた JWT（Cf-Access-Jwt-Assertion）を検証する。
 * Access 側の設定ミスで素通しになっても、ここで止める（多層防御）。
 * 設定値が無いときは必ず false（fail closed）。infixer.link の src/lib/server/access.ts と同じ
 */
export async function verifyAccess(
	request: Request,
	config: { teamDomain?: string; aud?: string },
): Promise<boolean> {
	const { teamDomain, aud } = config;
	if (!teamDomain || !aud) return false;

	const token = request.headers.get("cf-access-jwt-assertion");
	if (!token) return false;

	if (!jwks || jwksTeam !== teamDomain) {
		jwks = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
		jwksTeam = teamDomain;
	}
	try {
		await jwtVerify(token, jwks, { issuer: `https://${teamDomain}`, audience: aud });
		return true;
	} catch {
		return false;
	}
}

/** 開発サーバーでだけ、localhost を認証なしで通す（本番のホスト名が localhost になることはない） */
export function isLocalDev(url: URL): boolean {
	return import.meta.env.DEV && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
}

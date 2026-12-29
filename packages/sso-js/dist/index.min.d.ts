interface FetchOptions {
    fetcher?: typeof fetch;
    signal?: AbortSignal;
}

declare const DEFAULT_SSO_ENDPOINT = "https://webdav-connect.jianguoyun.net.cn";
interface PkcePair {
    verifier: string;
    challenge: string;
}
interface WebDavAuthSession extends PkcePair {
    url: string;
}
interface WebDavCredentials {
    username: string;
    userid: string;
    access_token: string;
}
type CallbackInput = string | URL | URLSearchParams | Record<string, string | undefined>;
declare function createPkcePair(): Promise<PkcePair>;
declare function createAuthSession({ app, endpoint, }: {
    app: string;
    endpoint?: string;
}): Promise<WebDavAuthSession>;
declare function extractCallbackToken(input: CallbackInput): string | null;
declare function exchangeAuthToken({ token, verifier, endpoint, fetcher, signal, }: FetchOptions & {
    token: string;
    verifier: string;
    endpoint?: string;
}): Promise<WebDavCredentials>;

declare const DEFAULT_LLM_GATEWAY_BASE_URL = "https://ai.jianguoyun.com";
interface LlmGatewayOptions extends FetchOptions {
    baseUrl?: string;
}
interface DeviceAuthorizationResponse {
    device_code: string;
    user_code: string;
    verification_uri: string;
    interval: number;
    expires_in: number;
}
interface GatewayTokenResponse {
    access_token: string;
    token_type: 'Bearer';
    expires_in: number;
    refresh_token: string;
    refresh_expires_in: number;
}
interface CancelDeviceAuthorizationResponse {
    status: 'cancelled';
}
interface GatewayErrorResponse {
    code: string;
    message: string;
    retriable?: boolean;
}
type DeviceTokenResult = {
    ok: true;
    status: 200;
    data: GatewayTokenResponse;
} | {
    ok: false;
    status: 202 | 400 | 403;
    error: GatewayErrorResponse;
};
interface LlmGatewayEndpoints {
    models: string;
    rateLimits: string;
    v1ChatCompletions: string;
    openaiCompatibleBaseUrl: string;
}
declare class LlmGatewayRequestError extends Error {
    readonly status: number;
    readonly code?: string | undefined;
    readonly retriable?: boolean | undefined;
    constructor(message: string, status: number, code?: string | undefined, retriable?: boolean | undefined);
}
declare function getLlmGatewayEndpoints(baseUrl?: string): LlmGatewayEndpoints;
declare function createVerificationUrl({ verificationUri, userCode, }: {
    verificationUri: string;
    userCode?: string;
}): string;
declare function createDeviceAuthorization({ clientId, ...options }: LlmGatewayOptions & {
    clientId: string;
}): Promise<DeviceAuthorizationResponse>;
declare function exchangeDeviceToken({ deviceCode, userCode, baseUrl, fetcher, signal, }: LlmGatewayOptions & {
    deviceCode: string;
    userCode: string;
}): Promise<DeviceTokenResult>;
declare function cancelDeviceAuthorization({ deviceCode, ...options }: LlmGatewayOptions & {
    deviceCode: string;
}): Promise<CancelDeviceAuthorizationResponse>;
declare function refreshToken({ refreshToken: token, ...options }: LlmGatewayOptions & {
    refreshToken: string;
}): Promise<GatewayTokenResponse>;

export { type CallbackInput, type CancelDeviceAuthorizationResponse, DEFAULT_LLM_GATEWAY_BASE_URL, DEFAULT_SSO_ENDPOINT, type DeviceAuthorizationResponse, type DeviceTokenResult, type GatewayErrorResponse, type GatewayTokenResponse, type LlmGatewayEndpoints, type LlmGatewayOptions, LlmGatewayRequestError, type PkcePair, type WebDavAuthSession, type WebDavCredentials, cancelDeviceAuthorization, createAuthSession, createDeviceAuthorization, createPkcePair, createVerificationUrl, exchangeAuthToken, exchangeDeviceToken, extractCallbackToken, getLlmGatewayEndpoints, refreshToken };

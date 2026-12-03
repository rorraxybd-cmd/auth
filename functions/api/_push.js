// ... existing code ...
export async function sendPush(env, subscription, payloadObj) {
    if (!subscription || !subscription.endpoint || !subscription.keys) {
        return { ok: false, error: 'Invalid subscription' };
    }
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
        return { ok: false, error: 'VAPID keys not configured' };
    }

    try {
        const { endpoint, keys } = subscription;
        const aud = new URL(endpoint).origin;
        const { privateKey, pubBytes } = await importVapidKeys(env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
        const jwt = await makeVapidJwt(aud, env.VAPID_SUBJECT || 'mailto:admin@rorraxy.com', privateKey);
        const body = await encryptPayload(JSON.stringify(payloadObj), keys.p256dh, keys.auth);

        const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
                'Authorization': `vapid t=${jwt}, k=${bytesToB64u(pubBytes)}`,
                'Content-Encoding': 'aes128gcm',
                'Content-Type': 'application/octet-stream',
                'TTL': '60',
                'Urgency': 'high'
            },
            body
        });

        await res.text().catch(() => '');
        return { ok: res.ok, status: res.status };
    } catch (e) {
        return { ok: false, error: e.message };
    }
}

// Testes do envio de push (rodar: npm test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import webpush from 'web-push';
import { createPushSender, nowInSaoPaulo, sendDueReminders } from '../netlify/lib/push.mjs';

const vapid = webpush.generateVAPIDKeys();
const env = {
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: 'mailto:teste@example.com'
};

// Inscrição falsa, mas com chaves no formato que o navegador gera
function fakeSubscription() {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    return {
        endpoint: 'https://fcm.googleapis.com/fcm/send/teste',
        keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') }
    };
}

// Monta a requisição HTTP real que o web-push faria com as opções usadas pelo nosso envio
async function requestSentBySender() {
    let captured;
    const client = {
        setVapidDetails: webpush.setVapidDetails,
        sendNotification: async (subscription, payload, options) => { captured = { subscription, payload, options }; }
    };
    const send = createPushSender(env, client);
    await send(fakeSubscription(), JSON.stringify({ title: 'Lembrete', body: 'Hoje você toca' }));
    return webpush.generateRequestDetails(captured.subscription, captured.payload, {
        ...captured.options,
        vapidDetails: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }
    });
}

test('lembretes saem como urgentes (senão o Samsung segura até abrir o app)', async () => {
    const request = await requestSentBySender();
    assert.equal(request.headers.Urgency, 'high');
});

test('lembrete atrasado mais de 2 h é descartado (TTL)', async () => {
    const request = await requestSentBySender();
    assert.equal(request.headers.TTL, 2 * 60 * 60);
});

test('sem chaves VAPID não monta o envio', () => {
    assert.equal(createPushSender({}), null);
});

test('servidor em UTC usa o horário de Brasília', () => {
    // 15:00 UTC = 12:00 em Brasília
    const sp = nowInSaoPaulo(new Date(Date.UTC(2026, 10, 18, 15, 0)));
    assert.deepEqual([sp.getDate(), sp.getHours(), sp.getMinutes()], [18, 12, 0]);
});

function memoryStore(entries) {
    const data = new Map(Object.entries(entries).map(([k, v]) => [k, JSON.stringify(v)]));
    return {
        async get(k) { return data.has(k) ? JSON.parse(data.get(k)) : null; },
        async setJSON(k, v) { data.set(k, JSON.stringify(v)); },
        async delete(k) { data.delete(k); },
        async list() { return { blobs: [...data.keys()].map(key => ({ key })) }; }
    };
}

test('manda o lembrete do culto uma vez só e registra no cadastro', async () => {
    // Maeme toca quarta 18/11/2026 (culto 19:30, lembretes 12:00 e 17:30)
    const store = memoryStore({ maeme: { subscription: fakeSubscription(), organist: 'Maeme', sent: [] } });
    const sent = [];
    const send = async (sub, payload) => { sent.push(JSON.parse(payload).body); };

    await sendDueReminders(store, send, new Date(2026, 10, 18, 12, 0));
    await sendDueReminders(store, send, new Date(2026, 10, 18, 12, 15));
    assert.equal(sent.length, 1);
    assert.match(sent[0], /culto/);

    await sendDueReminders(store, send, new Date(2026, 10, 18, 17, 30));
    assert.equal(sent.length, 2);
    assert.ok((await store.get('maeme')).sent.some(k => k.includes('Nov 18 2026_oficial_17:30')));
});

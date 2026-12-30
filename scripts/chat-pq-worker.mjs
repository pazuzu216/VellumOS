import { CipherSuite, HkdfSha256, Aes256Gcm } from '@hpke/core';
import { XWing } from '@hpke/hybridkem-x-wing';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import wasm from '@rabbit-company/x-wing';

const kem = new XWing();
const KEM = 'MLKEM768-X25519';
const DSA = 'ML-DSA-65';
const subtle = crypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const encode = value => encoder.encode(JSON.stringify(['VellumOS.Chat.XWing.MLDSA65.v3',value]));
const keyData = ({kid, identity, kemKey, signingKey}) => encode(['keys',kid,identity,kemKey,signingKey]);
const info = (sender, kid) => encode(['wrap',sender,kid]);

function b64(bytes) {
    const view = new Uint8Array(bytes);
    if (view.toBase64) return view.toBase64();
    let binary = '';
    for (let i=0;i<view.length;i+=8192) binary += String.fromCharCode(...view.subarray(i,i+8192));
    return btoa(binary);
}

function raw(text) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text);
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i=0;i<bytes.length;i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

// Keep HPKE's X-Wing suite ID, key schedule, info and AEAD identical on both paths.
const nativeKem = {
    id: kem.id,
    importPublic: bytes => subtle.importKey('raw-public',bytes,KEM,false,['encapsulateBits']),
    importPrivate: bytes => subtle.importKey('raw-seed',bytes,KEM,false,['decapsulateBits']),
    async encap({recipientPublicKey}) {
        const {sharedKey, ciphertext} = await subtle.encapsulateBits(KEM,recipientPublicKey);
        return {sharedSecret:sharedKey, enc:ciphertext};
    },
    decap({recipientKey,enc}) {
        return subtle.decapsulateBits(KEM,recipientKey,enc);
    }
};

const wasmKem = {
    id: kem.id,
    importPublic: bytes => bytes,
    importPrivate: bytes => new Uint8Array(bytes),
    async encap({recipientPublicKey}) {
        const {sharedSecret,ciphertext} = await wasm.encapsulate(recipientPublicKey);
        return {sharedSecret:sharedSecret.buffer,enc:ciphertext.buffer};
    },
    async decap({recipientKey,enc}) {
        return (await wasm.decapsulate(new Uint8Array(enc),recipientKey)).buffer;
    }
};

// Probe once with disposable keys, before accepting any untrusted message.
// Never retry failed verification or decryption with a different provider.
async function supportsNative(name) {
    try {
        const isKem = name === KEM;
        const sk = await subtle.importKey('raw-seed',new Uint8Array(32),name,false,[isKem?'decapsulateBits':'sign']);
        const use = [isKem?'encapsulateBits':'verify'];
        const pub = await subtle.exportKey('raw-public',await subtle.getPublicKey(sk,use));
        const pk = await subtle.importKey('raw-public',pub,name,false,use);
        if (!isKem) {
            const data = new Uint8Array(1);
            return await subtle.verify(name,pk,await subtle.sign(name,sk,data),data);
        }
        const {ciphertext,sharedKey} = await subtle.encapsulateBits(name,pk);
        const opened = await subtle.decapsulateBits(name,sk,ciphertext);
        return ciphertext.byteLength === kem.encSize && sharedKey.byteLength === kem.secretSize && b64(opened) === b64(sharedKey);
    } catch {
        return false;
    }
}

async function selectKem() {
    if (await supportsNative(KEM)) return nativeKem;
    try {
        // CSP may prohibit WebAssembly even when the API is present.
        await wasm.publicKey(new Uint8Array(32));
        return wasmKem;
    } catch {
        return kem;
    }
}

const providers = Promise.all([selectKem(),supportsNative(DSA)]).then(([provider,useDsa]) => ({
    provider,useDsa,suite:new CipherSuite({kem:provider,kdf:new HkdfSha256(),aead:new Aes256Gcm()})
}));

async function privateKem(seed,provider) {
    const pair = await kem.deriveKeyPair(seed.slice(0,32));
    // Existing E2EE3 keys are derived from the login seed by hpke-js, not raw imports.
    const privateKey = provider === kem ? pair.privateKey
        : await provider.importPrivate(await kem.serializePrivateKey(pair.privateKey));
    return {privateKey,kemKey:b64(await kem.serializePublicKey(pair.publicKey))};
}

async function initKeys(seed,kid,identity,provider,useDsa) {
    const {privateKey,kemKey} = await privateKem(seed,provider);
    const sign = ml_dsa65.keygen(seed.slice(32));
    const signingKey = b64(sign.publicKey);
    const secret = useDsa
        ? await subtle.importKey('raw-seed',seed.slice(32),DSA,false,['sign'])
        : sign.secretKey;
    const bundle = {kid,identity,kemKey,signingKey};
    const signature = b64(await signData(secret,keyData(bundle),useDsa));
    return {kid,privateKey,secret,bundle:{...bundle,signature}};
}

function signData(key,data,native) {
    return native ? subtle.sign(DSA,key,data) : ml_dsa65.sign(data,key);
}

// Cache public imports by their actual bytes, never a peer-supplied key ID.
function publicCache() {
    const entries = new Map();
    return async (text,load) => {
        if (entries.has(text)) return entries.get(text);
        const key = await load(raw(text));
        if (entries.size >= 64) entries.delete(entries.keys().next().value);
        entries.set(text,key);
        return key;
    };
}

// One worker per logged-in client. Only the active private keys are retained.
export function createExecutor() {
    let active;
    const publicKem = publicCache();
    const publicDsa = publicCache();
    return async function execute({op,seed,kid,identity,keys,packet,plain}) {
        const {provider,useDsa,suite} = await providers;
        async function verify(sig,data) {
            const key = await publicDsa(keys.signingKey,bytes => useDsa
                ? subtle.importKey('raw-public',bytes,DSA,false,['verify']) : bytes);
            return useDsa ? subtle.verify(DSA,key,raw(sig),data) : ml_dsa65.verify(raw(sig),data,key);
        }
        if (op === 'check') {
            if (!await verify(keys.signature,keyData(keys))) throw Error('Invalid PQ key signature');
            return true;
        }
        if (op === 'init') {
            if (!(seed instanceof Uint8Array) || seed.length !== 64) throw Error('Invalid PQ seed');
            active = await initKeys(seed,kid,identity,provider,useDsa);
            return active.bundle;
        }
        if (op === 'seal') {
            if (!active || active.kid !== kid) throw Error('Missing active PQ signing key');
            const {secret} = active;
            const aes = crypto.getRandomValues(new Uint8Array(32));
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const key = await subtle.importKey('raw',aes,'AES-GCM',false,['encrypt']);
            const ct = await subtle.encrypt({name:'AES-GCM',iv},key,encoder.encode(plain));
            const wraps = [];
            for (const entry of keys) {
                const recipientPublicKey = await publicKem(entry.kemKey,bytes => provider === kem
                    ? kem.deserializePublicKey(bytes) : provider.importPublic(bytes));
                const sender = await suite.createSenderContext({recipientPublicKey,info:info(kid,entry.kid)});
                wraps.push({kid:entry.kid,enc:b64(sender.enc),ek:b64(await sender.seal(aes))});
            }
            const body = {v:3,kid,iv:b64(iv),ct:b64(ct),wraps,ts:Date.now()};
            return {body,sig:b64(await signData(secret,encode(['msg',body]),useDsa))};
        }
        if (op !== 'open') throw Error('Unknown PQ operation');
        const {body,sig} = packet;
        if (body.v !== 3 || body.kid !== keys.kid ||
            !await verify(sig,encode(['msg',body]))) throw Error('Invalid PQ message signature');
        const wrap = body.wraps.find(w => w.kid === kid);
        if (!wrap) throw Error('Not a recipient');
        const recipientKey = active && kid === active.kid
            ? active.privateKey : (await privateKem(seed,provider)).privateKey;
        const recipient = await suite.createRecipientContext({recipientKey,enc:raw(wrap.enc),info:info(body.kid,kid)});
        const key = await subtle.importKey('raw',await recipient.open(raw(wrap.ek)),'AES-GCM',false,['decrypt']);
        return decoder.decode(await subtle.decrypt({name:'AES-GCM',iv:raw(body.iv)},key,raw(body.ct)));
    };
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
    const execute = createExecutor();
    self.onmessage = async ({data}) => {
        try { self.postMessage({id:data.id,result:await execute(data)}); }
        catch (error) { self.postMessage({id:data.id,error:error.message}); }
    };
}

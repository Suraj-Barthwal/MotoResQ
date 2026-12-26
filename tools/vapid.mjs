// Makes the key that signs push messages. Usage: node tools/vapid.mjs   Put the line in .env, or in the server's settings on Render.
import { generateKeyPairSync } from 'node:crypto'
console.log(`VAPID_PRIVATE_KEY=${generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }).d}`)

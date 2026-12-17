import { network } from 'hardhat';
import { parseEther } from 'viem';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const { viem } = await network.create();
const client = await viem.getPublicClient();
if (await client.getChainId() !== 31337) throw new Error('Local test network only (31337).');
const ticket = await viem.deployContract('SecureTicket');
const now = (await client.getBlock()).timestamp;
const start = now + 7n * 86400n;
const end = start + 4n * 3600n;
for (const hash of [
  await ticket.write.createPaidEvent(['Casablanca Live', 250n, parseEther('0.01'), start, end]),
  await ticket.write.createEvent(['Tech Summit', 100n]),
  await ticket.write.createPaidEvent(['Marrakech Festival', 500n, parseEther('0.02'), start+86400n, end+86400n]),
]) { const receipt = await client.waitForTransactionReceipt({hash}); if(receipt.status !== 'success') throw new Error('Demo event creation failed'); }
const frontend = resolve('frontend');
await mkdir(frontend, {recursive:true});
await writeFile(resolve(frontend,'.env.local'), `VITE_CONTRACT_ADDRESS=${ticket.address}\n`);
console.log('SecureTicket deployed:',ticket.address);
console.log('Demo events created. Frontend .env.local written.');

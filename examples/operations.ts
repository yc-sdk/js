import assert from 'node:assert/strict';
import { YcSdk } from '@yc-sdk/core';
import { NetworkClient } from '@yc-sdk/vpc/v1';

const folderId = process.env.YC_FOLDER_ID;
if (!folderId) throw new Error('Set YC_FOLDER_ID');

const sdk = new YcSdk();
const networks = new NetworkClient(sdk);
const name = `yc-sdk-example-${Date.now()}`;
const signal = AbortSignal.timeout(120_000);

const created = await networks.create({ folderId, name, labels: { 'yc-sdk-example': 'true' } });
const network = await created.wait({ signal });
try {
  assert.equal(await networks.resolveId({ folderId, name }), network.id);
  console.log('created', network.id);
} finally {
  await (await networks.delete({ networkId: network.id })).wait({ signal });
  await sdk.close();
}

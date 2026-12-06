import { YcSdk } from '@yc-sdk/core';
import { NetworkClient } from '@yc-sdk/vpc/v1';

const folderId = process.env.YC_FOLDER_ID;
if (!folderId) throw new Error('Set YC_FOLDER_ID');

const sdk = new YcSdk(); // defaultCredentials(): YC_IAM_TOKEN, YC_SERVICE_ACCOUNT_KEY_FILE, metadata
const networks = new NetworkClient(sdk);
for await (const network of networks.listAll({ folderId }, { timeoutMs: 10_000 })) {
  console.log(network.id, network.name);
}
await sdk.close();

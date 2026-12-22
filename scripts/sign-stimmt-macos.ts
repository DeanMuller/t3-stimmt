import { sign, type SignOptions } from "@electron/osx-sign";

export const STIMMT_SIGNING_IDENTITY = "3FED6FFFF2E23E0F79B6FFD02DB38D80F96EBBC7";

export default async function signStimmt(options: SignOptions): Promise<void> {
  await sign({
    ...options,
    identity: STIMMT_SIGNING_IDENTITY,
    identityValidation: false,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    batchCodesignCalls: true,
  });
}

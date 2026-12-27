type Installer = Readonly<{ url: string; size: number; sha512: string }>
export function updatePayload(appId: string, info: unknown): Buffer
export function verifyUpdate(appId: string, info: unknown, publicKey: string): Installer
export function verifyInstaller(path: string, file: Installer): Promise<void>
export function verifyInstallerSync(path: string, file: Installer): void

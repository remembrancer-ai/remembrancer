import { createContext, useContext, type ReactNode } from 'react';

/** A block of code in a text. */
export interface VaultCode {
  /** The word after the opening fence, in lower case: `ts`. Empty when there is none. */
  readonly language: string;
  readonly text: string;
}

/** How a host draws a block of code; null for one it leaves as it is. Without a provider, all code is plain. */
export type RenderVaultCode = (code: VaultCode) => ReactNode;

const VaultCodeContext = createContext<RenderVaultCode | null>(null);

export function VaultCodeProvider({ render, children }: { render: RenderVaultCode | null; children: ReactNode }) {
  return <VaultCodeContext.Provider value={render}>{children}</VaultCodeContext.Provider>;
}

export const useRenderVaultCode = (): RenderVaultCode | null => useContext(VaultCodeContext);

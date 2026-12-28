import { app, ipcMain, safeStorage } from 'electron'
import { join } from 'path'
import { IPC, type AgentProfile, type AgentProfileInput } from '@shared/types'
import {
  agentProfiles,
  AgentProfileStore,
  setAgentProfileStore,
  type SecretCipher
} from '../agent/agent-profiles'
import { broadcast } from './broadcast'

const ENCRYPTED = 'v1:'
const RAW = 'raw:'

/** Same scheme as saved connections: plain text only when the OS has no key store. */
const cipher: SecretCipher = {
  encrypt: (value) =>
    safeStorage.isEncryptionAvailable()
      ? ENCRYPTED + safeStorage.encryptString(value).toString('base64')
      : RAW + value,
  decrypt: (stored) => {
    if (stored.startsWith(RAW)) return stored.slice(RAW.length)
    try {
      return safeStorage.decryptString(Buffer.from(stored.slice(ENCRYPTED.length), 'base64'))
    } catch {
      return undefined
    }
  }
}

export function registerAgentProfilesIpc(): void {
  setAgentProfileStore(
    new AgentProfileStore(join(app.getPath('userData'), 'agent-profiles.json'), cipher)
  )
  const changed = () => broadcast(IPC.agentProfilesChanged, agentProfiles().list())

  ipcMain.handle(IPC.agentProfilesList, () => agentProfiles().list())
  ipcMain.handle(IPC.agentProfilesSave, (_e, input: AgentProfileInput) => {
    const saved = agentProfiles().save(input)
    changed()
    return saved
  })
  ipcMain.handle(IPC.agentProfilesRemove, (_e, kind: AgentProfile['kind']) => {
    agentProfiles().remove(kind)
    changed()
  })
}

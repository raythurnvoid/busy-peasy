import type { Api, CalendarEvent, DataChanged, SignIn } from '../shared/api'
import type { AccessLevel, Question } from '../shared/approval'

declare global {
  interface Window {
    api: Api & {
      onDataChanged(callback: (change: DataChanged) => void): () => void
      onSignIn(callback: (state: SignIn) => void): () => void
      onShowEvent(callback: (event: CalendarEvent) => void): () => void
      onUpdateReady(callback: (version: string) => void): () => void
      onAgentCommand(callback: (name: string, args: Record<string, unknown>) => Promise<unknown>): () => void
      onAgentApproval(callback: (request: Question | null) => void): () => void
      answerAgentApproval(id: string, answer: AccessLevel | boolean): void
    }
  }
}

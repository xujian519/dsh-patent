/**
 * The durable PatentTeams Conversation Node Definition for the chat target:
 * one keyed Chat node per team, anchored at the `patent-teams/team-created`
 * event and updated by every later `patent-teams/*` event of the same team.
 * The same mechanism as `ui-workflow-run`'s workflow-run node; the fold core
 * lives in `teams-model.ts` and is shared with the Teams-tab view source.
 * @module dsh-client-ui-patent-teams/teams-definition
 */
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { projectTeamsCard, teamsNodeDefinition, type PatentTeamsCardData, type TeamsTeamState } from './teams-model.ts'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** One durable PatentTeams team: members, tasks, and progress. */
    'patent-teams': PatentTeamsCardData
  }
}

/** Durable PatentTeams event family folded into one keyed Chat node per team. */
export const patentTeamsCardDefinition: ConversationNodeDefinition<TeamsTeamState> = teamsNodeDefinition(
  'patent-teams',
  'chat',
  (context): ChatConversationViewNode | null => ({
    key: context.key,
    kind: 'patent-teams',
    id: context.id,
    target: 'chat',
    anchorSeq: context.anchorSeq,
    location: context.location,
    // The card is a durable team summary, so it stays at Turn level instead of
    // joining the process disclosure that collapses once the Turn completes.
    groupTree: 'turn',
    visibility: 'visible',
    data: projectTeamsCard(context.state),
  }),
)

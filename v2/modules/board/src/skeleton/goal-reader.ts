import type { GoalView } from '../config/board-view.ts'

export interface GoalReaderPort {
  listDirectForManager(input: {
    token: string
    workspaceId: string
    managerId: string
  }): Promise<GoalView[]>
}


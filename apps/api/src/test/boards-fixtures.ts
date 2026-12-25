export type WorkspaceResponse = {
  id: string;
};

export type BoardCardSummaryResponse = {
  id: string;
  organisationKey: string;
  key: string;
  labelIds: string[];
  assigneeIds: string[];
  customFieldValues: { fieldId: string; valueText: string | null }[];
  commentCount: number;
  attachmentCount: number;
  checklistDoneCount: number;
  checklistTotalCount: number;
  hasDescription: boolean;
  dueDateLocalDate: string | null;
  dueDateSlot: string | null;
  completedAt: string | null;
  coverUrl: string | null;
};

export type BoardResponse = {
  cards: BoardCardSummaryResponse[];
  workspaceCardKeyPrefixes?: string[];
  members?: { userId: string; role: string; source: string }[];
  viewerRole?: string;
  viewerSource?: string;
  viewerCanAccessWorkspace?: boolean;
  viewerIsWorkspaceAdmin?: boolean;
  customFieldValuesComplete?: boolean;
  checklistTemplates?: { id: string; title: string }[];
};

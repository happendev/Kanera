import { isSignal } from "@angular/core";
import type { CardDetailAttachmentsService } from "./card-detail-attachments.service";
import type { CardDetailChecklistItemDrawerService } from "./card-detail-checklist-item-drawer.service";
import type { CardDetailChecklistsService } from "./card-detail-checklists.service";
import type { CardDetailFieldsService } from "./card-detail-fields.service";
import type { CardDetailMetadataService } from "./card-detail-metadata.service";
import type { CardDetailComponent } from "./card-detail.component";

// Keep the model and each section stable for the lifetime of an open drawer. Children read only
// their selected signals, so an unrelated editor/popover update cannot dirty a large collection.
// Actions bind directly to the owning service or coordinator; no child loads data or subscribes to realtime.
function pickFrom<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((key) => {
    const value = source[key];
    return [key, typeof value === "function" && !isSignal(value) ? value.bind(source) : value];
  })) as Pick<T, K>;
}

const headerParentKeys = [
  "saveTitle", "boardId", "boardSummary", "canArchive", "canArchiveRole", "canEdit",
  "canEditRole", "canToggle", "cancelTitle", "card", "draftTitle", "editTitle", "editingTitle",
  "goToBoard", "isWatchingCard", "labels", "mode", "pendingReminder", "reminderLabel",
  "reminderPopoverOpen", "requestClose", "showCardKeys", "showCardWatchButton", "sourceLists",
  "toggleCardWatcherPopover", "toggleLayoutMode", "toggleReminderPopover", "watcherPopoverOpen", "workspaceId",
] as const;
const headerMetadataKeys = [
  "actionsMenuPlacement", "copyAgentPrompt", "copyBranchName", "copyCardKey", "copyCardLink",
  "copyToBoard", "duplicateCard", "moveToBoard", "moveToList", "moveToListPlacement",
  "setArchived", "toggleCompletion", "actionsMenuOpen", "archiving", "canMoveToBoard",
  "completionTickedCardId", "copyToBoardOpen", "currentList", "duplicating", "moveToBoardOpen",
  "moveToListAnchor", "moveToListOpen", "otherLists", "savingCompletion", "toggleActionsMenu",
  "toggleCopyToBoard", "toggleMoveToBoard", "toggleMoveToList",
  "boardMovePickerAt", "toggleBoardMovePicker",
] as const;
const headerAttachmentKeys = ["setCover", "coverUrl", "openCoverLightbox"] as const;
export type CardDetailHeaderModel =
  & Pick<CardDetailComponent, typeof headerParentKeys[number]>
  & Pick<CardDetailMetadataService, typeof headerMetadataKeys[number]>
  & Pick<CardDetailAttachmentsService, typeof headerAttachmentKeys[number]>;

const metadataParentKeys = [
  "assigneeIds", "boardId", "boardSummary", "canEdit", "canEditRole", "dueDateLocalDate",
  "cardLabelIds", "cardLabels", "currentUserId", "goToBoard", "labels", "members", "workspaceId",
] as const;
const metadataServiceKeys = [
  "createLabel", "setDueDate", "setStartDate", "toggleAssignee", "toggleLabel",
  "assignedLabels", "assignedMembers", "assigneeProfileActions", "canCreateLabels",
  "currentList", "dueDateDueSoon", "dueDateInputValue", "dueDateOverdue", "dueDatePickerOpen",
  "dueDateSlot", "dueDateText", "durationHint", "hasDueDate", "hasStartDate", "labelPickerOpen",
  "memberPickerOpen", "moveToListOpen", "startDateInputValue", "startDatePickerOpen",
  "startDateText", "timelineEnabled", "toggleDueDatePicker", "toggleLabelPicker",
  "toggleMemberPicker", "toggleMoveToList", "toggleStartDatePicker",
  "boardMovePickerAt", "canMoveToBoard", "dueDateLateText", "moveToBoard", "toggleBoardMovePicker",
] as const;
export type CardDetailMetadataModel =
  & Pick<CardDetailComponent, typeof metadataParentKeys[number]>
  & Pick<CardDetailMetadataService, typeof metadataServiceKeys[number]>;

const descriptionParentKeys = [
  "onSaveDescription", "canEdit", "canEditRole", "cancelEditDescription", "cardId", "descriptionKnown", "detailError",
  "descriptionExpanded", "descriptionOverflows", "discardDescriptionDraft", "draftDescription", "editingDescription",
  "editorInitialValue", "imageLightbox", "labels", "linkRevision", "members",
  "mirrorStatus", "onDescriptionDraftChange", "onDescriptionViewerClick", "recoveredDescriptionDraft",
  "startEditDescription", "toggleDescriptionExpanded", "workspaceId",
] as const;
const descriptionAttachmentKeys = ["openInlineAttachment"] as const;
export type CardDetailDescriptionModel =
  & Pick<CardDetailComponent, typeof descriptionParentKeys[number]>
  & Pick<CardDetailAttachmentsService, typeof descriptionAttachmentKeys[number]>;

const fieldsParentKeys = [
  "canEdit", "canEditRole", "currentUserId", "customFields", "members", "workspaceId",
] as const;
const fieldsServiceKeys = [
  "clearCfField", "setCheckboxField", "setDateField", "setField", "setUrlField",
  "toggleSelectOption", "toggleUserValue", "cfPickerFieldId", "customFieldValuesByFieldId",
  "formatFieldDate", "optionIdsFor", "optionsForField", "selectedOptionsByFieldId",
  "selectedUsersByFieldId", "toggleCfPicker", "userIdsFor",
] as const;
export type CardDetailFieldsModel =
  & Pick<CardDetailComponent, typeof fieldsParentKeys[number]>
  & Pick<CardDetailFieldsService, typeof fieldsServiceKeys[number]>;

const checklistsParentKeys = [
  "assigneeIds", "canEdit", "canEditRole", "currentUserId", "labels", "members", "workspaceId",
] as const;
const checklistsServiceKeys = [
  "applyChecklistTemplate", "bulkSetChecklistItemAssignee", "bulkSetChecklistItemDueDate",
  "checklistItemActionsMenuPlacement", "createChecklist", "convertChecklistItemToCard",
  "createChecklistItem", "deleteChecklist", "deleteChecklistItemFromMenu", "dropChecklist",
  "dropChecklistItem", "saveChecklistItem", "saveChecklistTitle", "setChecklistItemAssignee",
  "setChecklistItemDueDate", "toggleChecklistItem", "creatingChecklist", "addingItemChecklistId",
  "applyingChecklistTemplates", "availableChecklistTemplates", "bulkChecklistAssigneePickerId",
  "bulkChecklistDueDatePickerId", "cancelAddItem", "cancelChecklistItem",
  "cancelChecklistTitle", "checklistDropListId", "checklistDropListIdsFor",
  "checklistItemActionsMenuId", "checklistItemAssigneePickerId", "checklistItemDueDatePickerId",
  "checklistItemPresentationById", "checklistProgressById", "checklistTemplatePickerOpen",
  "checklistTemplateQuery", "checklistTemplates", "draftChecklistTitle", "draftItemText",
  "editingChecklistId", "editingItemId", "filteredChecklistTemplates", "hiddenChecklistItemCount",
  "hideCompletedChecklistItems", "isChecklistCollapsed", "isChecklistItemExpanded",
  "subChecklistsByItemId", "toggleChecklistItemExpanded", "isChecklistTemplateApplied",
  "newItemText", "onChecklistDragEnded",
  "onChecklistDragMoved", "onChecklistDragStarted", "moveChecklistItemBy",
  "openChecklistItemDetailsFromMenu", "startAddItem", "startEditChecklist", "startEditItem",
  "startEditChecklistItemFromMenu", "subChecklistProgressByItemId", "tickedChecklistItemId",
  "toggleBulkChecklistAssigneePicker", "toggleBulkChecklistDueDatePicker",
  "toggleChecklistCollapsed", "toggleChecklistItemAssigneePicker",
  "toggleChecklistItemDueDatePicker", "toggleChecklistTemplatePicker",
  "toggleCompletedChecklistItems", "topLevelChecklists", "visibleChecklistItems",
] as const;
const checklistsDrawerKeys = ["openChecklistItemDetail", "openChecklistItemId"] as const;
export type CardDetailChecklistsModel =
  & Pick<CardDetailComponent, typeof checklistsParentKeys[number]>
  & Pick<CardDetailChecklistsService, typeof checklistsServiceKeys[number]>
  & Pick<CardDetailChecklistItemDrawerService, typeof checklistsDrawerKeys[number]>;

const attachmentsParentKeys = [
  "canEdit", "canEditRole", "coverAttachmentId", "labels",
] as const;
const attachmentsServiceKeys = [
  "acceptAttr", "confirmDeleteAttachment", "downloadAttachment", "onAttachmentSelected", "setCover",
  "attachmentDisplayById", "attachmentDragActive", "openAttachmentAudio", "openAttachmentImage",
  "openAttachmentMarkdown", "openAttachmentPdf", "openAttachmentText", "openAttachmentHtml",
  "openAttachmentVideo", "uploads", "visibleAttachments",
] as const;
export type CardDetailAttachmentsModel =
  & Pick<CardDetailComponent, typeof attachmentsParentKeys[number]>
  & Pick<CardDetailAttachmentsService, typeof attachmentsServiceKeys[number]>;

export function createCardDetailViewModel(parent: CardDetailComponent) {
  return {
    header: {
      ...pickFrom(parent, headerParentKeys),
      ...pickFrom(parent.metadataService, headerMetadataKeys),
      ...pickFrom(parent.attachmentsService, headerAttachmentKeys),
    } satisfies CardDetailHeaderModel,
    metadata: {
      ...pickFrom(parent, metadataParentKeys),
      ...pickFrom(parent.metadataService, metadataServiceKeys),
    } satisfies CardDetailMetadataModel,
    description: {
      ...pickFrom(parent, descriptionParentKeys),
      ...pickFrom(parent.attachmentsService, descriptionAttachmentKeys),
    } satisfies CardDetailDescriptionModel,
    fields: {
      ...pickFrom(parent, fieldsParentKeys),
      ...pickFrom(parent.fieldsService, fieldsServiceKeys),
    } satisfies CardDetailFieldsModel,
    checklists: {
      ...pickFrom(parent, checklistsParentKeys),
      ...pickFrom(parent.checklistsService, checklistsServiceKeys),
      ...pickFrom(parent.itemDrawerService, checklistsDrawerKeys),
    } satisfies CardDetailChecklistsModel,
    attachments: {
      ...pickFrom(parent, attachmentsParentKeys),
      ...pickFrom(parent.attachmentsService, attachmentsServiceKeys),
    } satisfies CardDetailAttachmentsModel,
  };
}

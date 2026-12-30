import type { ErrorCatalog } from "./source.js";

// fr translations of the API error catalog. Terms and voice follow apps/web/src/locale/GLOSSARY.md.
export const fr: ErrorCatalog = {
  "external reference already exists": "la référence externe existe déjà",
  "Custom templates are not available on your plan. Upgrade to save and use your own templates.":
    "Les modèles personnalisés ne sont pas disponibles avec votre forfait. Passez à un forfait supérieur pour enregistrer et utiliser les vôtres.",
  "This template is too large to save. Leave the cards out, or shorten their descriptions.":
    "Ce modèle est trop volumineux pour être enregistré. N'incluez pas les cartes ou raccourcissez leurs descriptions.",
  "board not in workspace":
    "le tableau n'est pas dans l'espace de travail",
  "template not found":
    "modèle introuvable",
  "AI agent access is turned off for this organisation":
    "L'accès des agents IA est désactivé pour cette organisation.",
  "Additional notification destinations are not available on your plan. Upgrade to configure ntfy, Gotify, or a personal webhook.":
    "Les destinations de notification supplémentaires ne sont pas disponibles avec votre forfait. Passez à un forfait supérieur pour configurer ntfy, Gotify ou un webhook personnel.",
  "All purchased seats are in use. Buy more seats to add this person.":
    "Tous les sièges achetés sont utilisés. Achetez des sièges supplémentaires pour ajouter cette personne.",
  "An account already exists for this email. Sign in to accept the invite.":
    "Un compte existe déjà pour cette adresse e-mail. Connectez-vous pour accepter l'invitation.",
  "Billing cancellation could not be confirmed, so the organisation was not deleted. Please try again.":
    "L'annulation de la facturation n'a pas pu être confirmée, l'organisation n'a donc pas été supprimée. Veuillez réessayer.",
  "Board syncing requires Pro in both participating organisations.":
    "La liaison de tableaux nécessite Pro dans les deux organisations participantes.",
  "CSV did not contain any rows":
    "Le CSV ne contenait aucune ligne.",
  "Device code is invalid or expired":
    "Le code d'appareil est invalide ou a expiré.",
  "GitHub App is already configured through the deployment environment":
    "La GitHub App est déjà configurée par l'environnement de déploiement.",
  "GitHub App is configured through the deployment environment":
    "La GitHub App est configurée par l'environnement de déploiement.",
  "GitHub App is shared with other organisations and can only be changed through the deployment environment":
    "La GitHub App est partagée avec d'autres organisations et ne peut être modifiée que via l'environnement de déploiement.",
  "GitHub App is not configured":
    "La GitHub App n'est pas configurée.",
  "GitHub App manifest could not be completed":
    "Le manifeste de la GitHub App n'a pas pu être finalisé.",
  "GitHub App not found":
    "GitHub App introuvable.",
  "GitHub App setup is managed by the hosted deployment":
    "La configuration de la GitHub App est gérée par le déploiement hébergé.",
  "GitHub App user authorization is not configured for this deployment":
    "L'autorisation utilisateur de la GitHub App n'est pas configurée pour ce déploiement.",
  "GitHub installation could not be verified":
    "L'installation GitHub n'a pas pu être vérifiée.",
  "GitHub installation not found":
    "Installation GitHub introuvable.",
  "GitHub manifest state did not match this organisation":
    "L'état du manifeste GitHub ne correspond pas à cette organisation.",
  "GitHub user authorization could not be verified":
    "L'autorisation utilisateur GitHub n'a pas pu être vérifiée.",
  "GitHub user authorization is required to connect an installation":
    "Une autorisation utilisateur GitHub est requise pour connecter une installation.",
  "Global Work layout anchors are not available through this API":
    "Les ancres de disposition Global Work ne sont pas disponibles via cette API.",
  "Gotify requires a server URL and app token":
    "Gotify nécessite une URL de serveur et un jeton d'application.",
  "Guests are not available on your plan. Upgrade to invite guests.":
    "Les invités ne sont pas disponibles avec votre forfait. Passez à un forfait supérieur pour pouvoir en inviter.",
  "Idempotency-Key must contain 1 to 255 visible ASCII characters":
    "Idempotency-Key doit contenir de 1 à 255 caractères ASCII visibles.",
  "Idempotency-Key was already used for a different request":
    "Idempotency-Key a déjà été utilisée pour une autre requête.",
  "Invalid Stripe webhook signature":
    "La signature du webhook Stripe est invalide.",
  "Invalid Stripe webhook":
    "Le webhook Stripe est invalide.",
  "Kanera export did not contain any lists":
    "L'export Kanera ne contenait aucune liste.",
  "MCP policy applies to hosted organisations only":
    "La politique MCP s'applique uniquement aux organisations hébergées.",
  "MCP subscriptions require an API or OAuth credential":
    "Les abonnements MCP nécessitent des identifiants d'API ou OAuth.",
  "MFA enrollment is not required":
    "L'inscription à la MFA n'est pas requise.",
  "MFA is required by this organisation":
    "Cette organisation exige la MFA.",
  "MFA is required by your organisation":
    "Votre organisation exige la MFA.",
  "No Stripe customer exists for this organisation":
    "Aucun client Stripe n'existe pour cette organisation.",
  "No Stripe subscription exists for this organisation":
    "Aucun abonnement Stripe n'existe pour cette organisation.",
  "No pending seat payment to confirm":
    "Aucun paiement de sièges en attente à confirmer.",
  "OAuth connection not found":
    "Connexion OAuth introuvable.",
  "Organisation members are added directly to the board, not invited as guests.":
    "Les membres de l'organisation sont ajoutés directement au tableau, et non invités comme invités externes.",
  "Seat capacity can only be changed for paid subscriptions":
    "Le nombre de sièges ne peut être modifié que pour les abonnements payants.",
  "Signups are currently disabled.":
    "Les inscriptions sont actuellement désactivées.",
  "Stripe did not return a checkout URL":
    "Stripe n'a pas renvoyé d'URL de paiement.",
  "Stripe is not configured":
    "Stripe n'est pas configuré.",
  "Stripe price is not configured":
    "Le prix Stripe n'est pas configuré.",
  "Stripe webhook secret is not configured":
    "Le secret du webhook Stripe n'est pas configuré.",
  "The invited boards are no longer available.":
    "Les tableaux auxquels vous avez été invité ne sont plus disponibles.",
  "There is already a pending invite for this email and board.":
    "Une invitation est déjà en attente pour cette adresse e-mail et ce tableau.",
  "This board invitation is invalid or has expired.":
    "Cette invitation au tableau est invalide ou a expiré.",
  "This invitation was sent to a different email address. Sign up with the invited address.":
    "Cette invitation a été envoyée à une autre adresse e-mail. Inscrivez-vous avec l'adresse invitée.",
  "This person already has access to this board.":
    "Cette personne a déjà accès à ce tableau.",
  "Trello export did not contain any lists":
    "L'export Trello ne contenait aucune liste.",
  "Update your billing details before adding seats.":
    "Mettez à jour vos informations de facturation avant d'ajouter des sièges.",
  "We haven't received confirmation of your payment yet. Complete it and try again.":
    "Nous n'avons pas encore reçu la confirmation de votre paiement. Finalisez-le, puis réessayez.",
  "Webhooks are not available on your plan. Upgrade to create webhooks.":
    "Les webhooks ne sont pas disponibles avec votre forfait. Passez à un forfait supérieur pour créer des webhooks.",
  "Workspace API keys and unattended AI agents are not available on your plan. Upgrade to create them, or use a personal API key or interactive agent connection.":
    "Les clés API d'espace de travail et les agents IA autonomes ne sont pas disponibles avec votre forfait. Passez à un forfait supérieur pour les créer, ou utilisez une clé API personnelle ou une connexion d'agent interactive.",
  "You have more assigned seats than that — remove members or guests first.":
    "Vous avez plus de sièges attribués que cela. Retirez d'abord des membres ou des invités.",
  "Your payment method needs attention before we can add seats. Update your payment method, then try again.":
    "Votre moyen de paiement nécessite votre attention avant que nous puissions ajouter des sièges. Mettez à jour votre moyen de paiement, puis réessayez.",
  "a board cannot be both a mirror source and a mirror target":
    "Un tableau ne peut pas être à la fois source et cible d'un miroir.",
  "a board cannot mirror itself":
    "Un tableau ne peut pas être son propre miroir.",
  "a checklist changed while preparing the batch; retry with fresh content":
    "Une checklist a changé pendant la préparation du lot\u00a0; réessayez avec un contenu à jour.",
  "a checklist item changed while applying the batch; retry with fresh content":
    "Un élément de checklist a changé pendant l'application du lot\u00a0; réessayez avec un contenu à jour.",
  "a comment changed while applying the batch; retry with a fresh comment list":
    "Un commentaire a changé pendant l'application du lot\u00a0; réessayez avec une liste de commentaires à jour.",
  "a demo reset is already running":
    "Une réinitialisation de la démo est déjà en cours.",
  "accessKeyId required":
    "accessKeyId est requis.",
  "account disabled":
    "Le compte est désactivé.",
  "activity cursor does not match this board":
    "Le curseur d'activité ne correspond pas à ce tableau.",
  "add/remove is only valid for multi-value select or user fields":
    "L'ajout ou le retrait n'est valable que pour les champs de sélection multiple ou d'utilisateur.",
  "administrator not found":
    "Administrateur introuvable.",
  "afterChecklistId not found":
    "afterChecklistId introuvable.",
  "afterItemId not found":
    "afterItemId introuvable.",
  "agent connection not found":
    "Connexion d'agent introuvable.",
  "agent run has already ended":
    "L'exécution de l'agent est déjà terminée.",
  "agent run not found":
    "Exécution de l'agent introuvable.",
  "an administrator with this email already exists":
    "Un administrateur avec cette adresse e-mail existe déjà.",
  "an idempotent request with this key is already in progress":
    "Une requête idempotente avec cette clé est déjà en cours.",
  "anchor page not found":
    "Page de référence introuvable.",
  "api key not found":
    "Clé API introuvable.",
  "archived cards are read-only":
    "Les cartes archivées sont en lecture seule.",
  "archived source lists cannot be mirrored":
    "Les listes source archivées ne peuvent pas être mises en miroir.",
  "archived target lists cannot be selected":
    "Les listes cibles archivées ne peuvent pas être sélectionnées.",
  "assignee is not an assignable member":
    "Le responsable n'est pas un membre assignable.",
  "attachment storage unavailable":
    "Le stockage des pièces jointes est indisponible.",
  "authorization_code is not allowed for this client":
    "authorization_code n'est pas autorisé pour ce client.",
  "beforeChecklistId not found":
    "beforeChecklistId introuvable.",
  "beforeItemId not found":
    "beforeItemId introuvable.",
  "billing is only available in hosted mode":
    "La facturation n'est disponible qu'en mode hébergé.",
  "board group not found":
    "Groupe de tableaux introuvable.",
  "board is not a standalone board":
    "Le tableau n'est pas un tableau autonome.",
  "board linking is disabled for one or more participating workspaces":
    "La liaison de tableaux est désactivée pour un ou plusieurs espaces de travail participants.",
  "board membership not found":
    "Appartenance au tableau introuvable.",
  "board mirror not found":
    "Miroir de tableau introuvable.",
  "board not found":
    "Tableau introuvable.",
  "board not in same workspace":
    "Le tableau n'est pas dans le même espace de travail.",
  "board ordering anchor not found":
    "Ancre d'ordre du tableau introuvable.",
  "boardId is required":
    "boardId est requis.",
  "boardIds must be unique":
    "Les boardIds doivent être uniques.",
  "starred board limit reached":
    "Vous avez atteint la limite de tableaux favoris.",
  "starred boards changed":
    "Vos tableaux favoris ont changé. Actualisez et réessayez.",
  "callback verification failed":
    "La vérification du callback a échoué.",
  "cannot change an inherited board admin role":
    "Impossible de modifier un rôle d'administrateur de tableau hérité.",
  "cannot change your own role":
    "Vous ne pouvez pas modifier votre propre rôle.",
  "cannot demote the last owner":
    "Impossible de rétrograder le dernier propriétaire.",
  "cannot react to your own attachment":
    "Vous ne pouvez pas réagir à votre propre pièce jointe.",
  "cannot react to your own comment":
    "Vous ne pouvez pas réagir à votre propre commentaire.",
  "comment body must contain visible text":
    "Le commentaire doit contenir du texte visible.",
  "cannot remove an inherited board admin":
    "Impossible de retirer un administrateur de tableau hérité.",
  "cannot remove or downgrade the last workspace admin":
    "Impossible de retirer ou de rétrograder le dernier administrateur de l'espace de travail.",
  "cannot remove yourself":
    "Vous ne pouvez pas vous retirer vous-même.",
  "cannot reparent into descendant":
    "Impossible de déplacer un élément dans l'un de ses descendants.",
  "cannot reparent into self":
    "Impossible de déplacer un élément dans lui-même.",
  "card is already in this queue":
    "La carte est déjà dans cette file.",
  "card is completed or archived":
    "La carte est terminée ou archivée.",
  "card is not assigned to that user":
    "La carte n'est pas assignée à cet utilisateur.",
  "card is not assigned to the Global Work user":
    "La carte n'est pas assignée à l'utilisateur Global Work.",
  "card key prefix is already reserved":
    "Le préfixe de clé de carte est déjà réservé.",
  "card key prefix must match ^[A-Z][A-Z0-9]{1,9}$":
    "Le préfixe de clé de carte doit correspondre à ^[A-Z][A-Z0-9]{1,9}$.",
  "card must be assigned to the Global Work user":
    "La carte doit être assignée à l'utilisateur Global Work.",
  "card not found":
    "Carte introuvable.",
  "cardLimit must be between 1 and 100":
    "cardLimit doit être compris entre 1 et 100.",
  "cardOffset must be a non-negative integer":
    "cardOffset doit être un entier positif ou nul.",
  "chat destination not found":
    "Destination de chat introuvable.",
  "checklist item not found":
    "Élément de checklist introuvable.",
  "checklist not found":
    "Checklist introuvable.",
  "choose a day/month order for ambiguous dates":
    "Choisissez un ordre jour/mois pour les dates ambiguës.",
  "choose a priority custom field":
    "Choisissez un champ personnalisé de priorité.",
  "client authentication required":
    "L'authentification du client est requise.",
  "client cannot use this authorization request":
    "Le client ne peut pas utiliser cette demande d'autorisation.",
  "client is not a service connection":
    "Le client n'est pas une connexion de service.",
  "client not found":
    "Client introuvable.",
  "client token was already used for another card create":
    "Le jeton client a déjà été utilisé pour créer une autre carte.",
  "code, redirect_uri, and code_verifier are required":
    "code, redirect_uri et code_verifier sont requis.",
  "configure a webhook URL before rotating its secret":
    "Configurez une URL de webhook avant de renouveler son secret.",
  "could not add workspace member":
    "Impossible d'ajouter le membre à l'espace de travail.",
  "could not create board":
    "Impossible de créer le tableau.",
  "could not generate an available card key prefix":
    "Impossible de générer un préfixe de clé de carte disponible.",
  "could not resolve work-history range":
    "Impossible de déterminer la période de l'historique de travail.",
  "cursor does not belong to card comments":
    "Le curseur n'appartient pas aux commentaires de la carte.",
  "custom field mapping target not found":
    "Cible de correspondance du champ personnalisé introuvable.",
  "custom field names must be unique within a workspace":
    "Les noms des champs personnalisés doivent être uniques dans un espace de travail.",
  "custom field not found":
    "Champ personnalisé introuvable.",
  "custom field trigger field is invalid":
    "Le champ personnalisé du déclencheur est invalide.",
  "custom field trigger user is not a workspace member":
    "L'utilisateur du déclencheur de champ personnalisé n'est pas membre de l'espace de travail.",
  "custom field trigger value does not match field type":
    "La valeur du déclencheur de champ personnalisé ne correspond pas au type du champ.",
  "delivery not found":
    "Envoi introuvable.",
  "dependencies are disabled for this workspace":
    "Les dépendances sont désactivées pour cet espace de travail.",
  "destination credentials are required":
    "Les identifiants de la destination sont requis.",
  "email already registered":
    "Cette adresse e-mail est déjà enregistrée.",
  "email not found":
    "Adresse e-mail introuvable.",
  "enable the destination before sending a test":
    "Activez la destination avant d'envoyer un test.",
  "enabled automations require at least one action":
    "Les automatisations activées nécessitent au moins une action.",
  "enrollment incomplete":
    "L'inscription n'est pas terminée.",
  "enter a demo password because no existing demo password is available":
    "Saisissez un mot de passe de démo, car aucun mot de passe de démo existant n'est disponible.",
  "entityId is not a card in this workspace":
    "entityId n'est pas une carte de cet espace de travail.",
  "entityId is not a checklist in this workspace":
    "entityId n'est pas une checklist de cet espace de travail.",
  "entityId is not a checklist item in this workspace":
    "entityId n'est pas un élément de checklist de cet espace de travail.",
  "entityId is not a comment in this workspace":
    "entityId n'est pas un commentaire de cet espace de travail.",
  "entityId is not an attachment in this workspace":
    "entityId n'est pas une pièce jointe de cet espace de travail.",
  "expected a single option":
    "Une seule option est attendue.",
  "expected a single user":
    "Un seul utilisateur est attendu.",
  "external link not found":
    "Lien externe introuvable.",
  "failed to persist web push configuration":
    "Impossible d'enregistrer la configuration des notifications push web.",
  "feedback could not be delivered right now":
    "Le retour n’a pas pu être transmis pour le moment.",
  "feedback limit reached; try again later":
    "La limite d’envoi de retours est atteinte. Réessayez plus tard.",
  "feedback reporting is only available on Kanera Cloud":
    "L’envoi de retours est disponible uniquement sur Kanera Cloud.",
  "file too large":
    "Le fichier est trop volumineux.",
  "following and reminders need a personal API key or OAuth connection":
    "Le suivi et les rappels nécessitent une clé API personnelle ou une connexion OAuth.",
  "import columns cannot be changed now":
    "Les colonnes de l'import ne peuvent plus être modifiées.",
  "import is not ready to commit":
    "L'import n'est pas prêt à être validé.",
  "import not found":
    "Import introuvable.",
  "imports cannot create a second board in a standalone board":
    "Un import ne peut pas créer un second tableau dans un tableau autonome.",
  "inline media from integrations must be uploaded to Kanera before embedding":
    "Les médias intégrés provenant d'intégrations doivent être importés dans Kanera avant d'être intégrés.",
  "invalid Discord webhook url":
    "URL de webhook Discord invalide.",
  "invalid MCP service credential":
    "Identifiants de service MCP invalides.",
  "invalid Slack incoming webhook url":
    "URL de webhook entrant Slack invalide.",
  "invalid Telegram credentials":
    "Identifiants Telegram invalides.",
  "invalid activity cursor":
    "Curseur d'activité invalide.",
  "invalid card feed cursor":
    "Curseur du flux de cartes invalide.",
  "invalid client credentials":
    "Identifiants client invalides.",
  "invalid commentId":
    "commentId invalide.",
  "invalid completed cards cursor":
    "Curseur des cartes terminées invalide.",
  "invalid credentials":
    "Identifiants invalides.",
  "invalid current password":
    "Mot de passe actuel incorrect.",
  "invalid invite":
    "Invitation invalide.",
  "invalid notification destination url":
    "URL de destination de notification invalide.",
  "invalid or expired MCP access token":
    "Jeton d'accès MCP invalide ou expiré.",
  "invalid or expired challenge":
    "Demande de vérification invalide ou expirée.",
  "invalid or expired invitation":
    "Invitation invalide ou expirée.",
  "invalid or expired verification code":
    "Code de vérification invalide ou expiré.",
  "invalid password":
    "Mot de passe incorrect.",
  "invalid refresh token":
    "Jeton d'actualisation invalide.",
  "invalid reset token":
    "Jeton de réinitialisation invalide.",
  "invalid source":
    "Source invalide.",
  "invalid status (expected pending|dispatched)":
    "Statut invalide (attendu\u00a0: pending|dispatched).",
  "invalid status":
    "Statut invalide.",
  "invalid verification code":
    "Code de vérification invalide.",
  "invalid webhook url":
    "URL de webhook invalide.",
  "invalid work cursor":
    "Curseur de travail invalide.",
  "invalid work-done day range":
    "Plage de jours du travail accompli invalide.",
  "invalid work-history cursor":
    "Curseur de l'historique de travail invalide.",
  "invitation already accepted":
    "L'invitation a déjà été acceptée.",
  "items in nested checklists do not support descriptions":
    "Les éléments des checklists imbriquées ne prennent pas en charge les descriptions.",
  "label mapping target not found in workspace":
    "Cible de correspondance de l'étiquette introuvable dans l'espace de travail.",
  "label not in workspace":
    "L'étiquette n'est pas dans l'espace de travail.",
  "limit must be a positive integer":
    "limit doit être un entier positif.",
  "list mapping target not found in workspace":
    "Cible de correspondance de la liste introuvable dans l'espace de travail.",
  "list not in workspace":
    "La liste n'est pas dans l'espace de travail.",
  "listId must identify a list in the monitored workspace":
    "listId doit identifier une liste de l'espace de travail surveillé.",
  "member mapping target not found in workspace":
    "Cible de correspondance du membre introuvable dans l'espace de travail.",
  "nested checklist items do not support assignees or due dates":
    "Les éléments de checklist imbriqués ne prennent pas en charge les responsables ni les dates d'échéance.",
  "nested checklist items do not support descriptions":
    "Les éléments de checklist imbriqués ne prennent pas en charge les descriptions.",
  "nested checklist items support only text and completion":
    "Les éléments de checklist imbriqués ne prennent en charge que le texte et l'état terminé.",
  "no active organisation membership":
    "Aucune appartenance active à une organisation.",
  "no file uploaded":
    "Aucun fichier envoyé.",
  "note has changed since editing started":
    "La note a changé depuis le début de la modification.",
  "note is being edited by another user":
    "La note est en cours de modification par un autre utilisateur.",
  "note tree contains a cycle":
    "L'arborescence des notes contient un cycle.",
  "notes are disabled for this workspace":
    "Les notes sont désactivées pour cet espace de travail.",
  "notes can only be nested 3 levels deep":
    "Les notes ne peuvent être imbriquées que sur 3 niveaux.",
  "notification destination host is not allowed":
    "L'hôte de la destination de notification n'est pas autorisé.",
  "notification destination host resolves to a blocked address":
    "L'hôte de la destination de notification pointe vers une adresse bloquée.",
  "notification destination url must not contain a fragment":
    "L'URL de la destination de notification ne doit pas contenir de fragment.",
  "notification destination url must not contain credentials":
    "L'URL de la destination de notification ne doit pas contenir d'identifiants.",
  "notification server url must not contain a query string":
    "L'URL du serveur de notification ne doit pas contenir de chaîne de requête.",
  "ntfy requires a server URL and topic":
    "ntfy nécessite une URL de serveur et un sujet.",
  "one or more action checklist template ids are invalid":
    "Un ou plusieurs identifiants de modèle de checklist de l'action sont invalides.",
  "one or more action label ids are invalid":
    "Un ou plusieurs identifiants d'étiquette de l'action sont invalides.",
  "one or more action list ids are invalid":
    "Un ou plusieurs identifiants de liste de l'action sont invalides.",
  "one or more action user ids are not assignable workspace members":
    "Un ou plusieurs identifiants d'utilisateur de l'action ne sont pas des membres assignables de l'espace de travail.",
  "one or more action webhook endpoint ids are invalid":
    "Un ou plusieurs identifiants de point de terminaison webhook de l'action sont invalides.",
  "one or more card ids are not in this board":
    "Un ou plusieurs identifiants de carte ne font pas partie de ce tableau.",
  "one or more cards were not found on this board":
    "Une ou plusieurs cartes sont introuvables sur ce tableau.",
  "one or more checklist item ids do not match the supplied board, card, or checklist":
    "Un ou plusieurs identifiants d'élément de checklist ne correspondent pas au tableau, à la carte ou à la checklist indiqués.",
  "one or more checklists were not found on their cards":
    "Une ou plusieurs checklists sont introuvables sur leurs cartes.",
  "one or more label ids are invalid":
    "Un ou plusieurs identifiants d'étiquette sont invalides.",
  "one or more set custom field ids are invalid":
    "Un ou plusieurs identifiants de champ personnalisé à définir sont invalides.",
  "one or more source lists are not in the source workspace":
    "Une ou plusieurs listes source ne sont pas dans l'espace de travail source.",
  "one or more target lists are not in the target workspace":
    "Une ou plusieurs listes cibles ne sont pas dans l'espace de travail cible.",
  "one or more trigger user ids are not assignable workspace members":
    "Un ou plusieurs identifiants d'utilisateur du déclencheur ne sont pas des membres assignables de l'espace de travail.",
  "one or more user ids are not assignable members":
    "Un ou plusieurs identifiants d'utilisateur ne sont pas des membres assignables.",
  "only an owner can change owner roles":
    "Seul un propriétaire peut modifier les rôles de propriétaire.",
  "only an owner can remove an owner":
    "Seul un propriétaire peut retirer un propriétaire.",
  "only failed deliveries can be retried":
    "Seuls les envois en échec peuvent être relancés.",
  "only failed emails can be retried":
    "Seuls les e-mails en échec peuvent être relancés.",
  "only failed push notifications can be retried":
    "Seules les notifications push en échec peuvent être relancées.",
  "only failed webhook deliveries can be retried":
    "Seuls les envois de webhook en échec peuvent être relancés.",
  "only pending emails can be cancelled":
    "Seuls les e-mails en attente peuvent être annulés.",
  "only pending outbox events can be cancelled":
    "Seuls les événements de la boîte d'envoi en attente peuvent être annulés.",
  "only pending outbox events can be retried":
    "Seuls les événements de la boîte d'envoi en attente peuvent être relancés.",
  "only pending push notifications can be cancelled":
    "Seules les notifications push en attente peuvent être annulées.",
  "only pending webhook deliveries can be cancelled":
    "Seuls les envois de webhook en attente peuvent être annulés.",
  "only user sessions can create an organisation":
    "Seules les sessions utilisateur peuvent créer une organisation.",
  "only user sessions can delete an organisation":
    "Seules les sessions utilisateur peuvent supprimer une organisation.",
  "option not found":
    "Option introuvable.",
  "options are only valid for select fields":
    "Les options ne sont valables que pour les champs de sélection.",
  "organisation is unavailable for billing":
    "L'organisation n'est pas disponible pour la facturation.",
  "organisation membership is not active":
    "L'appartenance à l'organisation n'est pas active.",
  "organisation membership not found":
    "Appartenance à l'organisation introuvable.",
  "organisation name does not match":
    "Le nom de l'organisation ne correspond pas.",
  "organisation not found":
    "Organisation introuvable.",
  "organisation owners and admins already inherit standalone board access":
    "Les propriétaires et administrateurs de l'organisation héritent déjà de l'accès aux tableaux autonomes.",
  "organisation owners and admins are always workspace admins":
    "Les propriétaires et administrateurs de l'organisation sont toujours administrateurs de l'espace de travail.",
  "organisation owners and admins cannot be removed from a workspace":
    "Les propriétaires et administrateurs de l'organisation ne peuvent pas être retirés d'un espace de travail.",
  "outbox event not found":
    "Événement de la boîte d'envoi introuvable.",
  "paid plans require trialing, active, or past_due billing status":
    "Les forfaits payants nécessitent un statut de facturation trialing, active ou past_due.",
  "parent note in different scope":
    "La note parente se trouve dans une autre portée.",
  "parent note not found":
    "Note parente introuvable.",
  "parentItemId must identify a top-level item on this card":
    "parentItemId doit identifier un élément de premier niveau de cette carte.",
  "pending invitation not found":
    "Invitation en attente introuvable.",
  "plan changes are only available in hosted mode":
    "Les changements de forfait ne sont disponibles qu'en mode hébergé.",
  "priority anchor is not visible":
    "L'ancre de priorité n'est pas visible.",
  "priority field must be an active select or text field in this workspace":
    "Le champ de priorité doit être un champ de sélection ou de texte actif de cet espace de travail.",
  "provide ids to add or remove":
    "Indiquez les identifiants à ajouter ou à retirer.",
  "public board card reads require listId and cardLimit; use includeCards=false for board metadata":
    "La lecture des cartes d'un tableau public nécessite listId et cardLimit\u00a0; utilisez includeCards=false pour les métadonnées du tableau.",
  "push messaging is managed by the hosted deployment":
    "La messagerie push est gérée par le déploiement hébergé.",
  "push notification not found":
    "Notification push introuvable.",
  "rate limit exceeded":
    "Limite de requêtes dépassée.",
  "redirect URIs must use HTTPS, except localhost callbacks":
    "Les URI de redirection doivent utiliser HTTPS, sauf pour les callbacks localhost.",
  "redirect_uri is not registered":
    "redirect_uri n'est pas enregistrée.",
  "refresh token client mismatch":
    "Le jeton d'actualisation ne correspond pas au client.",
  "refresh token reuse or expiry detected":
    "Réutilisation ou expiration du jeton d'actualisation détectée.",
  "refresh_token is not allowed for this client":
    "refresh_token n'est pas autorisé pour ce client.",
  "refresh_token is required":
    "refresh_token est requis.",
  "remindAt must be in the future":
    "remindAt doit être dans le futur.",
  "requested scope exceeds the service connection maximum":
    "La portée demandée dépasse le maximum de la connexion de service.",
  "resource is required":
    "resource est requis.",
  "scratchpad page has changed since it was read":
    "La page du bloc-notes a changé depuis sa lecture.",
  "secretAccessKey required":
    "secretAccessKey est requis.",
  "security challenge failed":
    "La vérification de sécurité a échoué.",
  "security challenge required":
    "Une vérification de sécurité est requise.",
  "set custom field copy source is invalid":
    "La source de copie du champ personnalisé est invalide.",
  "set custom field value does not match field type":
    "La valeur du champ personnalisé ne correspond pas au type du champ.",
  "share target must be an active user in your organisation":
    "Le destinataire du partage doit être un utilisateur actif de votre organisation.",
  "since must be a cursor returned by a previous call":
    "since doit être un curseur renvoyé par un appel précédent.",
  "smtp is configured by environment variables":
    "SMTP est configuré par des variables d'environnement.",
  "smtp is configured by the hosted deployment":
    "SMTP est configuré par le déploiement hébergé.",
  "smtp password required":
    "Le mot de passe SMTP est requis.",
  "smtpConfig required":
    "smtpConfig est requis.",
  "source lists must be unique":
    "Les listes source doivent être uniques.",
  "standalone board configuration must contain exactly one board":
    "La configuration d'un tableau autonome doit contenir exactement un tableau.",
  "standalone board import target not found":
    "Cible d'import du tableau autonome introuvable.",
  "standalone boards cannot contain another board":
    "Un tableau autonome ne peut pas contenir d'autre tableau.",
  "start dates and the timeline are disabled for this workspace":
    "Les dates de début et la chronologie sont désactivées pour cet espace de travail.",
  "storage is configured by environment variables":
    "Le stockage est configuré par des variables d'environnement.",
  "storage is configured by the hosted deployment":
    "Le stockage est configuré par le déploiement hébergé.",
  "storageConfig required":
    "storageConfig est requis.",
  "subscription limit reached":
    "Limite d'abonnements atteinte.",
  "subscription not found":
    "Abonnement introuvable.",
  "superadmin required":
    "Droits de superadministrateur requis.",
  "support session not found":
    "Session d'assistance introuvable.",
  "switch organisation to access this resource":
    "Changez d'organisation pour accéder à cette ressource.",
  "target board must be in the same workspace":
    "Le tableau cible doit être dans le même espace de travail.",
  "target board must differ from current board":
    "Le tableau cible doit être différent du tableau actuel.",
  "target checklist must have the same parent item":
    "La checklist cible doit avoir le même élément parent.",
  "target checklist not on this card":
    "La checklist cible n'est pas sur cette carte.",
  "target is not a removable board guest":
    "La cible n'est pas un invité du tableau pouvant être retiré.",
  "target list not in board workspace":
    "La liste cible n'est pas dans l'espace de travail du tableau.",
  "target list not in same workspace":
    "La liste cible n'est pas dans le même espace de travail.",
  "target list not in workspace":
    "La liste cible n'est pas dans l'espace de travail.",
  "target list required":
    "La liste cible est requise.",
  "target org not found or has no active owner to act as":
    "Organisation cible introuvable ou sans propriétaire actif au nom duquel agir.",
  "target user not found":
    "Utilisateur cible introuvable.",
  "targetListId is required for cross-workspace mirrors":
    "targetListId est requis pour les miroirs entre espaces de travail.",
  "targetListId must differ from source list":
    "targetListId doit être différent de la liste source.",
  "telegram requires a bot token and chat id":
    "Telegram nécessite un jeton de bot et un identifiant de chat.",
  "that is already your email address":
    "C'est déjà votre adresse e-mail.",
  "the credential that created this upload link is no longer valid":
    "Les identifiants qui ont créé ce lien d'envoi ne sont plus valides.",
  "the final active superadmin cannot be disabled":
    "Le dernier superadministrateur actif ne peut pas être désactivé.",
  "the mirror provider namespace is reserved":
    "L'espace de noms du fournisseur de miroirs est réservé.",
  "the notification inbox needs a personal API key or OAuth connection":
    "La boîte de notifications nécessite une clé API personnelle ou une connexion OAuth.",
  "the owner already has access":
    "Le propriétaire a déjà accès.",
  "the scratchpad needs a personal API key or OAuth connection":
    "Le bloc-notes nécessite une clé API personnelle ou une connexion OAuth.",
  "this GitHub installation is not accessible to the authorizing GitHub user":
    "Cette installation GitHub n'est pas accessible à l'utilisateur GitHub qui donne l'autorisation.",
  "this board mirror already exists":
    "Ce miroir de tableau existe déjà.",
  "this guest must subscribe to an assigned card":
    "Cet invité doit suivre une carte assignée.",
  "this invitation was sent to a different email address":
    "Cette invitation a été envoyée à une autre adresse e-mail.",
  "time in progress is disabled for this workspace":
    "Le temps en cours est désactivé pour cet espace de travail.",
  "too many attempts; request a new code":
    "Trop de tentatives\u00a0; demandez un nouveau code.",
  "triggerCustomFieldId and triggerCustomFieldValue are required":
    "triggerCustomFieldId et triggerCustomFieldValue sont requis.",
  "triggerDaysBefore is required":
    "triggerDaysBefore est requis.",
  "in-progress limit field must be a number field":
    "Le champ de limite du temps en cours doit être un champ numérique.",
  "triggerCustomFieldId is required":
    "triggerCustomFieldId est requis.",
  "triggerThresholdAmount is required":
    "triggerThresholdAmount est requis.",
  "triggerThresholdUnit is required":
    "triggerThresholdUnit est requis.",
  "triggerLabelId is required":
    "triggerLabelId est requis.",
  "triggerListId is required":
    "triggerListId est requis.",
  "triggerUserIds is required":
    "triggerUserIds est requis.",
  "unknown event":
    "Événement inconnu.",
  "unknown option for custom field trigger":
    "Option inconnue pour le déclencheur de champ personnalisé.",
  "unknown option for set custom field action":
    "Option inconnue pour l'action de définition de champ personnalisé.",
  "unknown option for this field":
    "Option inconnue pour ce champ.",
  "unknown or revoked OAuth client":
    "Client OAuth inconnu ou révoqué.",
  "unsubscribe link is invalid":
    "Le lien de désabonnement est invalide.",
  "unsupported OAuth resource":
    "Ressource OAuth non prise en charge.",
  "unsupported OAuth scope":
    "Portée OAuth non prise en charge.",
  "unsupported delivery mode":
    "Mode de livraison non pris en charge.",
  "unsupported file type":
    "Type de fichier non pris en charge.",
  "unsupported file type; pass a supported mimeType or a file name with a supported extension":
    "Type de fichier non pris en charge\u00a0; indiquez un mimeType pris en charge ou un nom de fichier avec une extension prise en charge.",
  "unsupported grant_type":
    "grant_type non pris en charge.",
  "upload a CSV file":
    "Envoyez un fichier CSV.",
  "upload a Kanera board JSON export":
    "Envoyez un export JSON de tableau Kanera.",
  "upload a Trello JSON export":
    "Envoyez un export JSON Trello.",
  "upload body is empty":
    "Le corps de l'envoi est vide.",
  "upload link is invalid, expired, or already used; create a new one":
    "Le lien d'envoi est invalide, a expiré ou a déjà été utilisé\u00a0; créez-en un nouveau.",
  "use /billing/checkout to start a Stripe checkout session":
    "Utilisez /billing/checkout pour démarrer une session de paiement Stripe.",
  "use /billing/portal to manage or cancel a Stripe subscription":
    "Utilisez /billing/portal pour gérer ou annuler un abonnement Stripe.",
  "use add/remove for multi-value fields":
    "Utilisez add/remove pour les champs à valeurs multiples.",
  "use the leave organisation action to remove yourself":
    "Utilisez l'action Quitter l'organisation pour vous retirer vous-même.",
  "user is already a board member":
    "L'utilisateur est déjà membre du tableau.",
  "user is already a workspace member":
    "L'utilisateur est déjà membre de l'espace de travail.",
  "user is not a workspace member":
    "L'utilisateur n'est pas membre de l'espace de travail.",
  "user is not visible in the selected work scope":
    "L'utilisateur n'est pas visible dans la portée de travail sélectionnée.",
  "user not found":
    "Utilisateur introuvable.",
  "users already associated with this organisation cannot accept board guest invites":
    "Les utilisateurs déjà associés à cette organisation ne peuvent pas accepter d'invitations d'invité à un tableau.",
  "users already in this organisation cannot accept board guest invites":
    "Les utilisateurs déjà membres de cette organisation ne peuvent pas accepter d'invitations d'invité à un tableau.",
  "variant must be original, cover, or thumbnail":
    "variant doit valoir original, cover ou thumbnail.",
  "verification code required":
    "Le code de vérification est requis.",
  "webhook not found":
    "Webhook introuvable.",
  "webhook requires a URL and signing secret":
    "Le webhook nécessite une URL et un secret de signature.",
  "webhook url host is not allowed":
    "L'hôte de l'URL du webhook n'est pas autorisé.",
  "webhook url host resolves to a blocked address":
    "L'hôte de l'URL du webhook pointe vers une adresse bloquée.",
  "webhook url must use http(s)":
    "L'URL du webhook doit utiliser http(s).",
  "webhook url must use https":
    "L'URL du webhook doit utiliser https.",
  "work view not found":
    "Vue de travail introuvable.",
  "work-done day cannot be in the future":
    "Le jour du travail accompli ne peut pas être dans le futur.",
  "work-history cursor does not match this query":
    "Le curseur de l'historique de travail ne correspond pas à cette requête.",
  "workspace must be a standard workspace":
    "L'espace de travail doit être un espace de travail standard.",
  "workspace name does not match":
    "Le nom de l'espace de travail ne correspond pas.",
  "workspace not found":
    "Espace de travail introuvable.",
  "organisation admins already have access to every board": "Les administrateurs de l'organisation ont déjà accès à tous les tableaux.",
  "duplicate board in invite": "Un tableau figure en double dans l'invitation.",
  "board not in your organisation": "Le tableau ne fait pas partie de votre organisation.",
  "workspace not in your organisation":
    "L'espace de travail ne fait pas partie de votre organisation.",
  "write-capable credential required":
    "Des identifiants avec droits d'écriture sont requis.",
  "you are already a member of this organisation":
    "Vous êtes déjà membre de cette organisation.",
  "you cannot disable your own account":
    "Vous ne pouvez pas désactiver votre propre compte.",
  "you cannot reset your own MFA":
    "Vous ne pouvez pas réinitialiser votre propre MFA.",
  "your membership of this organisation is suspended":
    "Votre appartenance à cette organisation est suspendue.",
  "validation failed":
    "La validation a échoué.",
  "internal error":
    "Une erreur interne s'est produite.",
  "forbidden":
    "Vous n'avez pas l'autorisation d'effectuer cette action.",
  "not found":
    "Introuvable.",
  "conflict":
    "Un conflit s'est produit.",
  "bad request":
    "Requête invalide.",
  "unauthorized":
    "Non autorisé.",
  "web push is not configured":
    "Les notifications push web ne sont pas configurées.",
  "push messages are disabled for this organisation":
    "Les messages push sont désactivés pour cette organisation.",
  "provide dueDateLocalDate when setting dueDateSlot":
    "Indiquez dueDateLocalDate lorsque vous définissez dueDateSlot.",
  "cannot leave as the last owner":
    "Vous ne pouvez pas quitter l'organisation en tant que dernier propriétaire.",
  "cannot remove the last owner":
    "Impossible de retirer le dernier propriétaire.",
  "notification destination url must use http(s)":
    "L'URL de la destination de notification doit utiliser http(s).",
  "notification destination url must use https":
    "L'URL de la destination de notification doit utiliser https.",
  "invalid authorization code":
    "Code d'autorisation invalide.",
  "authorization grant is revoked":
    "L'autorisation a été révoquée.",
  "Request body is too large":
    "Le corps de la requête est trop volumineux.",
  "Unsupported Media Type":
    "Type de média non pris en charge.",
  "Request body size did not match Content-Length":
    "La taille du corps de la requête ne correspond pas à Content-Length.",
  "Body cannot be empty when content-type is set to 'application/json'":
    "Le corps ne peut pas être vide lorsque content-type vaut 'application/json'.",
  "Body is not valid JSON but content-type is set to 'application/json'":
    "Le corps n'est pas un JSON valide alors que content-type vaut 'application/json'.",
  "Your plan's boards limit has been reached. Upgrade to add more.":
    "La limite de tableaux de votre forfait est atteinte. Passez à un forfait supérieur pour en ajouter.",
  "Your plan's members limit has been reached. Upgrade to add more.":
    "La limite de membres de votre forfait est atteinte. Passez à un forfait supérieur pour en ajouter.",
  "Your plan's enabled automations limit has been reached. Upgrade to add more.":
    "La limite d'automatisations activées de votre forfait est atteinte. Passez à un forfait supérieur pour en ajouter.",
  "This organisation is on the Free plan, which allows your AI agents and API keys {limit} requests per second on its boards, and the request queue is full. Retry shortly; Kanera Pro raises these limits.":
    "Cette organisation utilise le forfait Free, qui autorise vos agents IA et clés API à effectuer {limit} requêtes par seconde sur ses tableaux, et la file d'attente des requêtes est pleine. Réessayez dans un instant\u00a0; Kanera Pro augmente ces limites.",
  "This organisation is on the Free plan, which allows your AI agents and API keys {limit} requests per minute on its boards. Retry shortly; Kanera Pro raises these limits.":
    "Cette organisation utilise le forfait Free, qui autorise vos agents IA et clés API à effectuer {limit} requêtes par minute sur ses tableaux. Réessayez dans un instant\u00a0; Kanera Pro augmente ces limites.",
  "{field} not found":
    "{field} introuvable.",
  "{type} anchor not found":
    "Ancre {type} introuvable.",
  "{provider} requires a webhook url":
    "{provider} nécessite une URL de webhook.",
  "This setup cannot be saved as a template: {field} {problem}":
    "Cette configuration ne peut pas être enregistrée comme modèle : {field} {problem}",
  "Organisations can have up to {max} saved templates. Delete or replace one first.":
    "Les organisations peuvent avoir jusqu'à {max} modèles enregistrés. Supprimez-en ou remplacez-en un d'abord.",
  "CSV column {column} does not exist":
    "La colonne {column} du CSV n'existe pas.",
  "CSV exceeds the {max} column limit":
    "Le CSV dépasse la limite de {max} colonnes.",
  "CSV exceeds the {max} row limit":
    "Le CSV dépasse la limite de {max} lignes.",
  "File is too large. The maximum file size is {size}.":
    "Le fichier est trop volumineux. La taille maximale d'un fichier est de {size}.",
  "Workspaces can have up to {max} automations. Contact support if you need more.":
    "Un espace de travail peut contenir jusqu'à {max} automatisations. Contactez l'assistance si vous en avez besoin de plus.",
  "Your organisation has used its {quota} storage allowance. Upgrade the plan or remove files to upload more.":
    "Votre organisation a utilisé son espace de stockage de {quota}. Passez à un forfait supérieur ou supprimez des fichiers pour en importer d'autres.",
  "a priority queue holds at most {max} cards":
    "Une file de priorités contient au maximum {max} cartes.",
  "a scratchpad holds at most {max} pages":
    "Un bloc-notes contient au maximum {max} pages.",
  "a scratchpad holds at most {max} pages; capture to an existing page title":
    "Un bloc-notes contient au maximum {max} pages\u00a0; ajoutez plutôt la capture au titre d'une page existante.",
  "automation action checklist template not found: {name}":
    "Modèle de checklist de l'action d'automatisation introuvable\u00a0: {name}",
  "automation action custom field not found: {name}":
    "Champ personnalisé de l'action d'automatisation introuvable\u00a0: {name}",
  "automation action custom field option not found: {name}":
    "Option de champ personnalisé de l'action d'automatisation introuvable\u00a0: {name}",
  "automation action label not found: {name}":
    "Étiquette de l'action d'automatisation introuvable\u00a0: {name}",
  "automation action list not found: {name}":
    "Liste de l'action d'automatisation introuvable\u00a0: {name}",
  "automation trigger label not found: {name}":
    "Étiquette du déclencheur d'automatisation introuvable\u00a0: {name}",
  "automation trigger list not found: {name}":
    "Liste du déclencheur d'automatisation introuvable\u00a0: {name}",
  "starter card checklist template not found: {name}":
    "Modèle de checklist de la carte de départ introuvable\u00a0: {name}",
  "starter card label not found: {name}":
    "Étiquette de la carte de départ introuvable\u00a0: {name}",
  "starter card list not found: {name}":
    "Liste de la carte de départ introuvable\u00a0: {name}",
  "bulk delete only removes comments you authored; not authored by you: {ids}":
    "La suppression groupée ne retire que les commentaires dont vous êtes l'auteur\u00a0; commentaires d'autres auteurs\u00a0: {ids}",
  "cannot delete the last owner of {orgName}":
    "Impossible de supprimer le dernier propriétaire de {orgName}.",
  "cards[{index}]: {message}":
    "cards[{index}]\\u00a0: {message}",
  "comments not found on this board: {ids}":
    "Commentaires introuvables sur ce tableau\u00a0: {ids}",
  "could not parse CSV: {reason}":
    "Impossible d'analyser le CSV\u00a0: {reason}",
  "could not parse Kanera JSON: {reason}":
    "Impossible d'analyser le JSON Kanera\u00a0: {reason}",
  "could not parse Trello JSON: {reason}":
    "Impossible d'analyser le JSON Trello\u00a0: {reason}",
  "expected {type} value":
    "Valeur de type {type} attendue.",
  "invalid {provider} credentials":
    "Identifiants {provider} invalides.",
  "remindAt must be within {days} days":
    "remindAt doit être dans les {days} prochains jours.",
  "this attachment has no {variant} image":
    "Cette pièce jointe n'a pas d'image {variant}.",
  "a card cannot be related to itself": "Une carte ne peut pas être liée à elle-même.",
  "a completed card cannot block another card": "Une carte terminée ne peut pas bloquer une autre carte.",
  "cards must be in the same workspace to be related": "Les cartes doivent être dans le même espace de travail pour être liées.",
  "relation not found": "Relation introuvable.",
  "this relation would create a blocking cycle": "Cette relation créerait un cycle de blocage.",
  "This sign-in has expired. Start again.":
    "Cette connexion a expiré. Recommencez.",
  "This sign-in can't create an account.":
    "Cette connexion ne peut pas créer de compte.",
  "This sign-in can't be linked to your account.":
    "Cette connexion ne peut pas être associée à votre compte.",
  "Set a password or connect another sign-in method before removing this one.":
    "Définissez un mot de passe ou associez une autre méthode de connexion avant de supprimer celle-ci.",
  "confirm with your current password":
    "Confirmez avec votre mot de passe actuel.",
  "sign-in provider not available":
    "Fournisseur de connexion indisponible.",
  "sign-in method not found":
    "Méthode de connexion introuvable.",
  "only spreadsheet imports have sheets":
    "Seules les importations de feuilles de calcul ont des feuilles",
  "could not read the spreadsheet":
    "Impossible de lire la feuille de calcul",
  "spreadsheet did not contain any rows":
    "La feuille de calcul ne contenait aucune ligne",
  "spreadsheet exceeds the {max} row limit":
    "La feuille de calcul dépasse la limite de {max} lignes",
  "spreadsheet exceeds the {max} column limit":
    "La feuille de calcul dépasse la limite de {max} colonnes",
  "sheet {name} was not found in the spreadsheet":
    "La feuille {name} est introuvable dans la feuille de calcul",
  "enter an Azure DevOps organization name or URL":
    "Saisissez le nom ou l’URL d’une organisation Azure DevOps",
  "this project has no work items to import":
    "Ce projet ne contient aucun élément de travail à importer",
  "the selected lists have no tasks to import":
    "Les listes sélectionnées ne contiennent aucune tâche à importer",
  "the selected lists have more than {max} tasks":
    "Les listes sélectionnées contiennent plus de {max} tâches",
  "the project has more than {max} items":
    "Le projet contient plus de {max} éléments",
  "the project has no items this token can read":
    "Le projet ne contient aucun élément lisible avec ce jeton",
  "could not read from the connected service; try again in a few minutes":
    "Impossible de lire le service connecté ; réessayez dans quelques minutes",
  "there was nothing to import":
    "Il n’y avait rien à importer",
  "the requested item was not found in the connected service":
    "L’élément demandé est introuvable dans le service connecté",
  "the access token was rejected; check it is correct, unexpired and has read access":
    "Le jeton d’accès a été refusé ; vérifiez qu’il est correct, qu’il n’a pas expiré et qu’il dispose d’un accès en lecture",
  "the analysis was interrupted; start the import again":
    "L’analyse a été interrompue ; relancez l’importation",
  "organisation unavailable":
    "Organisation indisponible.",
  "Single sign-on isn't set up for this email domain.":
    "L'authentification unique (SSO) n'est pas configurée pour ce domaine de messagerie.",
  "Couldn't reach your organisation's identity provider. Try again, or ask an admin to check the single sign-on settings.":
    "Impossible de joindre le fournisseur d'identité de votre organisation. Réessayez ou demandez à un administrateur de vérifier les paramètres d'authentification unique (SSO).",
  "This organisation requires single sign-on. Continue with SSO to sign in.":
    "Cette organisation exige l'authentification unique. Continuez avec le SSO pour vous connecter.",
  "invalid identity provider url":
    "URL du fournisseur d'identité invalide.",
  "identity provider url must use https":
    "L'URL du fournisseur d'identité doit utiliser https.",
  "identity provider host is not allowed":
    "L'hôte du fournisseur d'identité n'est pas autorisé.",
  "A client secret is required.":
    "Un secret client est requis.",
  "Turn on single sign-on and verify a domain before requiring it.":
    "Activez l'authentification unique (SSO) et vérifiez un domaine avant de la rendre obligatoire.",
  "Sign in with single sign-on before requiring it, so you can't lock yourself out.":
    "Connectez-vous avec l'authentification unique (SSO) avant de la rendre obligatoire, pour ne pas vous bloquer l'accès.",
  "Couldn't reach the identity provider. Check the issuer URL.":
    "Impossible de joindre le fournisseur d'identité. Vérifiez l'URL de l'émetteur.",
  "single sign-on is not set up":
    "L'authentification unique (SSO) n'est pas configurée.",
  "An organisation can add up to 50 domains.":
    "Une organisation peut ajouter jusqu'à 50 domaines.",
  "This domain has already been added.":
    "Ce domaine a déjà été ajouté.",
  "domain not found":
    "Domaine introuvable.",
  "Another organisation has already verified this domain.":
    "Une autre organisation a déjà vérifié ce domaine.",
  "The verification record wasn't found yet. DNS changes can take a while to appear.":
    "L'enregistrement de vérification est introuvable pour l'instant. Les modifications DNS peuvent mettre un certain temps à apparaître.",
  "Single sign-on is available on Pro. Upgrade to set it up.":
    "L'authentification unique (SSO) est disponible avec Pro. Passez à un forfait supérieur pour la configurer.",
  "Your organisation requires an email address in one of its verified domains.":
    "Votre organisation exige une adresse e-mail appartenant à l’un de ses domaines vérifiés.",
  "The identity provider does not support this token endpoint authentication method.":
    "Le fournisseur d’identité ne prend pas en charge cette méthode d’authentification au point de terminaison des jetons.",
  "no single sign-on link for that email address":
    "Aucun lien d'authentification unique (SSO) pour cette adresse e-mail.",
  "Your plan's repeating cards limit has been reached. Upgrade to add more.": "La limite de cartes récurrentes de votre forfait est atteinte. Passez à un forfait supérieur pour en ajouter.",
  "the rule ends before it would create a card": "La règle se termine avant de créer une carte",
  "list is not in this workspace": "La liste ne fait pas partie de cet espace de travail",
  "that month does not have this day": "Ce mois ne comporte pas ce jour",
};

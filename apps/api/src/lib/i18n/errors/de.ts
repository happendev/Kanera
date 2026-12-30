import type { ErrorCatalog } from "./source.js";

// de translations of the API error catalog. Terms and voice follow apps/web/src/locale/GLOSSARY.md.
export const de: ErrorCatalog = {
  "external reference already exists": "die externe Referenz ist bereits vorhanden",
  "Custom templates are not available on your plan. Upgrade to save and use your own templates.":
    "Eigene Vorlagen sind in deinem Tarif nicht verfügbar. Führe ein Upgrade durch, um eigene Vorlagen zu speichern und zu verwenden.",
  "This template is too large to save. Leave the cards out, or shorten their descriptions.":
    "Diese Vorlage ist zu groß zum Speichern. Lass die Karten weg oder kürze ihre Beschreibungen.",
  "board not in workspace":
    "das Board gehört nicht zum Arbeitsbereich",
  "template not found":
    "Vorlage nicht gefunden",
  "AI agent access is turned off for this organisation":
    "Der Zugriff für KI-Agenten ist für diese Organisation deaktiviert.",
  "Additional notification destinations are not available on your plan. Upgrade to configure ntfy, Gotify, or a personal webhook.":
    "Zusätzliche Benachrichtigungsziele sind in deinem Tarif nicht verfügbar. Führe ein Upgrade durch, um ntfy, Gotify oder einen persönlichen Webhook einzurichten.",
  "All purchased seats are in use. Buy more seats to add this person.":
    "Alle gekauften Lizenzen sind belegt. Kaufe weitere Lizenzen, um diese Person hinzuzufügen.",
  "An account already exists for this email. Sign in to accept the invite.":
    "Für diese E-Mail-Adresse gibt es bereits ein Konto. Melde dich an, um die Einladung anzunehmen.",
  "Billing cancellation could not be confirmed, so the organisation was not deleted. Please try again.":
    "Die Kündigung der Abrechnung konnte nicht bestätigt werden, daher wurde die Organisation nicht gelöscht. Bitte versuche es erneut.",
  "Board syncing requires Pro in both participating organisations.":
    "Board-Synchronisierung erfordert Pro in beiden beteiligten Organisationen.",
  "CSV did not contain any rows":
    "Die CSV-Datei enthielt keine Zeilen.",
  "Device code is invalid or expired":
    "Der Gerätecode ist ungültig oder abgelaufen.",
  "GitHub App is already configured through the deployment environment":
    "Die GitHub App ist bereits über die Bereitstellungsumgebung konfiguriert.",
  "GitHub App is configured through the deployment environment":
    "Die GitHub App wird über die Bereitstellungsumgebung konfiguriert.",
  "GitHub App is shared with other organisations and can only be changed through the deployment environment":
    "Die GitHub App wird von anderen Organisationen genutzt und kann nur über die Bereitstellungsumgebung geändert werden.",
  "GitHub App is not configured":
    "Die GitHub App ist nicht konfiguriert.",
  "GitHub App manifest could not be completed":
    "Das GitHub-App-Manifest konnte nicht abgeschlossen werden.",
  "GitHub App not found":
    "GitHub App nicht gefunden.",
  "GitHub App setup is managed by the hosted deployment":
    "Die Einrichtung der GitHub App wird von der gehosteten Bereitstellung verwaltet.",
  "GitHub App user authorization is not configured for this deployment":
    "Die Benutzerautorisierung der GitHub App ist für diese Bereitstellung nicht konfiguriert.",
  "GitHub installation could not be verified":
    "Die GitHub-Installation konnte nicht überprüft werden.",
  "GitHub installation not found":
    "GitHub-Installation nicht gefunden.",
  "GitHub manifest state did not match this organisation":
    "Der Status des GitHub-Manifests passt nicht zu dieser Organisation.",
  "GitHub user authorization could not be verified":
    "Die GitHub-Benutzerautorisierung konnte nicht überprüft werden.",
  "GitHub user authorization is required to connect an installation":
    "Zum Verbinden einer Installation ist eine GitHub-Benutzerautorisierung erforderlich.",
  "Global Work layout anchors are not available through this API":
    "Global-Work-Layoutanker sind über diese API nicht verfügbar.",
  "Gotify requires a server URL and app token":
    "Gotify benötigt eine Server-URL und ein App-Token.",
  "Guests are not available on your plan. Upgrade to invite guests.":
    "Gäste sind in deinem Tarif nicht verfügbar. Führe ein Upgrade durch, um Gäste einzuladen.",
  "Idempotency-Key must contain 1 to 255 visible ASCII characters":
    "Idempotency-Key muss 1 bis 255 sichtbare ASCII-Zeichen enthalten.",
  "Idempotency-Key was already used for a different request":
    "Idempotency-Key wurde bereits für eine andere Anfrage verwendet.",
  "Invalid Stripe webhook signature":
    "Ungültige Stripe-Webhook-Signatur.",
  "Invalid Stripe webhook":
    "Ungültiger Stripe-Webhook.",
  "Kanera export did not contain any lists":
    "Der Kanera-Export enthielt keine Listen.",
  "MCP policy applies to hosted organisations only":
    "Die MCP-Richtlinie gilt nur für gehostete Organisationen.",
  "MCP subscriptions require an API or OAuth credential":
    "MCP-Abonnements erfordern API- oder OAuth-Zugangsdaten.",
  "MFA enrollment is not required":
    "Eine MFA-Einrichtung ist nicht erforderlich.",
  "MFA is required by this organisation":
    "Diese Organisation verlangt MFA.",
  "MFA is required by your organisation":
    "Deine Organisation verlangt MFA.",
  "No Stripe customer exists for this organisation":
    "Für diese Organisation gibt es keinen Stripe-Kunden.",
  "No Stripe subscription exists for this organisation":
    "Für diese Organisation gibt es kein Stripe-Abonnement.",
  "No pending seat payment to confirm":
    "Es gibt keine ausstehende Lizenzzahlung zu bestätigen.",
  "OAuth connection not found":
    "OAuth-Verbindung nicht gefunden.",
  "Organisation members are added directly to the board, not invited as guests.":
    "Mitglieder der Organisation werden direkt zum Board hinzugefügt und nicht als Gäste eingeladen.",
  "Seat capacity can only be changed for paid subscriptions":
    "Die Anzahl der Lizenzen kann nur bei kostenpflichtigen Abonnements geändert werden.",
  "Signups are currently disabled.":
    "Registrierungen sind derzeit deaktiviert.",
  "Stripe did not return a checkout URL":
    "Stripe hat keine Checkout-URL zurückgegeben.",
  "Stripe is not configured":
    "Stripe ist nicht konfiguriert.",
  "Stripe price is not configured":
    "Der Stripe-Preis ist nicht konfiguriert.",
  "Stripe webhook secret is not configured":
    "Das Stripe-Webhook-Secret ist nicht konfiguriert.",
  "The invited boards are no longer available.":
    "Die Boards, zu denen du eingeladen wurdest, sind nicht mehr verfügbar.",
  "There is already a pending invite for this email and board.":
    "Für diese E-Mail-Adresse und dieses Board gibt es bereits eine ausstehende Einladung.",
  "This board invitation is invalid or has expired.":
    "Diese Board-Einladung ist ungültig oder abgelaufen.",
  "This invitation was sent to a different email address. Sign up with the invited address.":
    "Diese Einladung wurde an eine andere E-Mail-Adresse gesendet. Registriere dich mit der eingeladenen Adresse.",
  "This person already has access to this board.":
    "Diese Person hat bereits Zugriff auf dieses Board.",
  "Trello export did not contain any lists":
    "Der Trello-Export enthielt keine Listen.",
  "Update your billing details before adding seats.":
    "Aktualisiere deine Rechnungsdaten, bevor du Lizenzen hinzufügst.",
  "We haven't received confirmation of your payment yet. Complete it and try again.":
    "Wir haben noch keine Bestätigung deiner Zahlung erhalten. Schließe die Zahlung ab und versuche es erneut.",
  "Webhooks are not available on your plan. Upgrade to create webhooks.":
    "Webhooks sind in deinem Tarif nicht verfügbar. Führe ein Upgrade durch, um Webhooks zu erstellen.",
  "Workspace API keys and unattended AI agents are not available on your plan. Upgrade to create them, or use a personal API key or interactive agent connection.":
    "Arbeitsbereich-API-Schlüssel und unbeaufsichtigte KI-Agenten sind in deinem Tarif nicht verfügbar. Führe ein Upgrade durch, um sie zu erstellen, oder verwende einen persönlichen API-Schlüssel oder eine interaktive Agent-Verbindung.",
  "You have more assigned seats than that — remove members or guests first.":
    "Es sind mehr Lizenzen zugewiesen, als diese Anzahl erlaubt. Entferne zuerst Mitglieder oder Gäste.",
  "Your payment method needs attention before we can add seats. Update your payment method, then try again.":
    "Deine Zahlungsmethode muss überprüft werden, bevor wir Lizenzen hinzufügen können. Aktualisiere deine Zahlungsmethode und versuche es dann erneut.",
  "a board cannot be both a mirror source and a mirror target":
    "Ein Board kann nicht gleichzeitig Quelle und Ziel einer Spiegelung sein.",
  "a board cannot mirror itself":
    "Ein Board kann sich nicht selbst spiegeln.",
  "a checklist changed while preparing the batch; retry with fresh content":
    "Eine Checkliste wurde während der Vorbereitung des Stapels geändert. Versuche es mit aktuellem Inhalt erneut.",
  "a checklist item changed while applying the batch; retry with fresh content":
    "Ein Checklistenpunkt wurde während der Anwendung des Stapels geändert. Versuche es mit aktuellem Inhalt erneut.",
  "a comment changed while applying the batch; retry with a fresh comment list":
    "Ein Kommentar wurde während der Anwendung des Stapels geändert. Versuche es mit einer aktuellen Kommentarliste erneut.",
  "a demo reset is already running":
    "Ein Zurücksetzen der Demo läuft bereits.",
  "accessKeyId required":
    "accessKeyId ist erforderlich.",
  "account disabled":
    "Das Konto ist deaktiviert.",
  "activity cursor does not match this board":
    "Der Aktivitätscursor passt nicht zu diesem Board.",
  "add/remove is only valid for multi-value select or user fields":
    "Hinzufügen/Entfernen ist nur für Mehrfachauswahl- oder Benutzerfelder gültig.",
  "administrator not found":
    "Administrator nicht gefunden.",
  "afterChecklistId not found":
    "afterChecklistId nicht gefunden.",
  "afterItemId not found":
    "afterItemId nicht gefunden.",
  "agent connection not found":
    "Agent-Verbindung nicht gefunden.",
  "agent run has already ended":
    "Die Ausführung des Agenten ist bereits beendet.",
  "agent run not found":
    "Ausführung des Agenten nicht gefunden.",
  "an administrator with this email already exists":
    "Es gibt bereits einen Administrator mit dieser E-Mail-Adresse.",
  "an idempotent request with this key is already in progress":
    "Eine idempotente Anfrage mit diesem Schlüssel wird bereits verarbeitet.",
  "anchor page not found":
    "Ankerseite nicht gefunden.",
  "api key not found":
    "API-Schlüssel nicht gefunden.",
  "archived cards are read-only":
    "Archivierte Karten sind schreibgeschützt.",
  "archived source lists cannot be mirrored":
    "Archivierte Quelllisten können nicht gespiegelt werden.",
  "archived target lists cannot be selected":
    "Archivierte Ziellisten können nicht ausgewählt werden.",
  "assignee is not an assignable member":
    "Die zugewiesene Person ist kein zuweisbares Mitglied.",
  "attachment storage unavailable":
    "Der Speicher für Anhänge ist nicht verfügbar.",
  "authorization_code is not allowed for this client":
    "authorization_code ist für diesen Client nicht zulässig.",
  "beforeChecklistId not found":
    "beforeChecklistId nicht gefunden.",
  "beforeItemId not found":
    "beforeItemId nicht gefunden.",
  "billing is only available in hosted mode":
    "Die Abrechnung ist nur im gehosteten Modus verfügbar.",
  "board group not found":
    "Board-Gruppe nicht gefunden.",
  "board is not a standalone board":
    "Das Board ist kein eigenständiges Board.",
  "board linking is disabled for one or more participating workspaces":
    "Das Verknüpfen von Boards ist für einen oder mehrere beteiligte Arbeitsbereiche deaktiviert.",
  "board membership not found":
    "Board-Mitgliedschaft nicht gefunden.",
  "board mirror not found":
    "Board-Spiegelung nicht gefunden.",
  "board not found":
    "Board nicht gefunden.",
  "board not in same workspace":
    "Das Board ist nicht im selben Arbeitsbereich.",
  "board ordering anchor not found":
    "Anker für die Board-Reihenfolge nicht gefunden.",
  "boardId is required":
    "boardId ist erforderlich.",
  "boardIds must be unique":
    "boardIds müssen eindeutig sein.",
  "starred board limit reached":
    "Du hast die maximale Anzahl markierter Boards erreicht.",
  "starred boards changed":
    "Deine markierten Boards haben sich geändert. Lade neu und versuche es erneut.",
  "callback verification failed":
    "Die Callback-Überprüfung ist fehlgeschlagen.",
  "cannot change an inherited board admin role":
    "Eine geerbte Board-Admin-Rolle kann nicht geändert werden.",
  "cannot change your own role":
    "Du kannst deine eigene Rolle nicht ändern.",
  "cannot demote the last owner":
    "Der letzte Inhaber kann nicht herabgestuft werden.",
  "cannot react to your own attachment":
    "Du kannst nicht auf deinen eigenen Anhang reagieren.",
  "cannot react to your own comment":
    "Du kannst nicht auf deinen eigenen Kommentar reagieren.",
  "comment body must contain visible text":
    "Der Kommentar muss sichtbaren Text enthalten.",
  "cannot remove an inherited board admin":
    "Ein geerbter Board-Admin kann nicht entfernt werden.",
  "cannot remove or downgrade the last workspace admin":
    "Der letzte Admin des Arbeitsbereichs kann nicht entfernt oder herabgestuft werden.",
  "cannot remove yourself":
    "Du kannst dich nicht selbst entfernen.",
  "cannot reparent into descendant":
    "Ein Element kann nicht in eines seiner Unterelemente verschoben werden.",
  "cannot reparent into self":
    "Ein Element kann nicht in sich selbst verschoben werden.",
  "card is already in this queue":
    "Die Karte ist bereits in dieser Warteschlange.",
  "card is completed or archived":
    "Die Karte ist erledigt oder archiviert.",
  "card is not assigned to that user":
    "Die Karte ist diesem Benutzer nicht zugewiesen.",
  "card is not assigned to the Global Work user":
    "Die Karte ist dem Global-Work-Benutzer nicht zugewiesen.",
  "card key prefix is already reserved":
    "Das Präfix für Kartenschlüssel ist bereits vergeben.",
  "card key prefix must match ^[A-Z][A-Z0-9]{1,9}$":
    "Das Präfix für Kartenschlüssel muss ^[A-Z][A-Z0-9]{1,9}$ entsprechen.",
  "card must be assigned to the Global Work user":
    "Die Karte muss dem Global-Work-Benutzer zugewiesen sein.",
  "card not found":
    "Karte nicht gefunden.",
  "cardLimit must be between 1 and 100":
    "cardLimit muss zwischen 1 und 100 liegen.",
  "cardOffset must be a non-negative integer":
    "cardOffset muss eine nicht negative ganze Zahl sein.",
  "chat destination not found":
    "Chat-Ziel nicht gefunden.",
  "checklist item not found":
    "Checklistenpunkt nicht gefunden.",
  "checklist not found":
    "Checkliste nicht gefunden.",
  "choose a day/month order for ambiguous dates":
    "Wähle eine Tag/Monat-Reihenfolge für mehrdeutige Datumsangaben.",
  "choose a priority custom field":
    "Wähle ein benutzerdefiniertes Feld für die Priorität.",
  "client authentication required":
    "Client-Authentifizierung erforderlich.",
  "client cannot use this authorization request":
    "Der Client kann diese Autorisierungsanfrage nicht verwenden.",
  "client is not a service connection":
    "Der Client ist keine Dienstverbindung.",
  "client not found":
    "Client nicht gefunden.",
  "client token was already used for another card create":
    "Das Client-Token wurde bereits für eine andere Kartenerstellung verwendet.",
  "code, redirect_uri, and code_verifier are required":
    "code, redirect_uri und code_verifier sind erforderlich.",
  "configure a webhook URL before rotating its secret":
    "Richte eine Webhook-URL ein, bevor du ihr Secret erneuerst.",
  "could not add workspace member":
    "Das Mitglied konnte nicht zum Arbeitsbereich hinzugefügt werden.",
  "could not create board":
    "Das Board konnte nicht erstellt werden.",
  "could not generate an available card key prefix":
    "Es konnte kein verfügbares Präfix für Kartenschlüssel erzeugt werden.",
  "could not resolve work-history range":
    "Der Zeitraum für den Arbeitsverlauf konnte nicht ermittelt werden.",
  "cursor does not belong to card comments":
    "Der Cursor gehört nicht zu den Kommentaren der Karte.",
  "custom field mapping target not found":
    "Zuordnungsziel für das benutzerdefinierte Feld nicht gefunden.",
  "custom field names must be unique within a workspace":
    "Namen benutzerdefinierter Felder müssen innerhalb eines Arbeitsbereichs eindeutig sein.",
  "custom field not found":
    "Benutzerdefiniertes Feld nicht gefunden.",
  "custom field trigger field is invalid":
    "Das benutzerdefinierte Feld des Auslösers ist ungültig.",
  "custom field trigger user is not a workspace member":
    "Der Benutzer des Feld-Auslösers ist kein Mitglied des Arbeitsbereichs.",
  "custom field trigger value does not match field type":
    "Der Wert des Feld-Auslösers passt nicht zum Feldtyp.",
  "delivery not found":
    "Zustellung nicht gefunden.",
  "dependencies are disabled for this workspace":
    "Abhängigkeiten sind für diesen Arbeitsbereich deaktiviert.",
  "destination credentials are required":
    "Zugangsdaten für das Ziel sind erforderlich.",
  "email already registered":
    "Diese E-Mail-Adresse ist bereits registriert.",
  "email not found":
    "E-Mail-Adresse nicht gefunden.",
  "enable the destination before sending a test":
    "Aktiviere das Ziel, bevor du einen Test sendest.",
  "enabled automations require at least one action":
    "Aktivierte Automatisierungen benötigen mindestens eine Aktion.",
  "enrollment incomplete":
    "Die Einrichtung ist nicht abgeschlossen.",
  "enter a demo password because no existing demo password is available":
    "Gib ein Demo-Passwort ein, da kein bestehendes Demo-Passwort verfügbar ist.",
  "entityId is not a card in this workspace":
    "entityId ist keine Karte in diesem Arbeitsbereich.",
  "entityId is not a checklist in this workspace":
    "entityId ist keine Checkliste in diesem Arbeitsbereich.",
  "entityId is not a checklist item in this workspace":
    "entityId ist kein Checklistenpunkt in diesem Arbeitsbereich.",
  "entityId is not a comment in this workspace":
    "entityId ist kein Kommentar in diesem Arbeitsbereich.",
  "entityId is not an attachment in this workspace":
    "entityId ist kein Anhang in diesem Arbeitsbereich.",
  "expected a single option":
    "Es wurde genau eine Option erwartet.",
  "expected a single user":
    "Es wurde genau ein Benutzer erwartet.",
  "external link not found":
    "Externer Link nicht gefunden.",
  "failed to persist web push configuration":
    "Die Web-Push-Konfiguration konnte nicht gespeichert werden.",
  "feedback could not be delivered right now":
    "Das Feedback konnte gerade nicht zugestellt werden.",
  "feedback limit reached; try again later":
    "Das Feedback-Limit ist erreicht. Versuche es später erneut.",
  "feedback reporting is only available on Kanera Cloud":
    "Feedback kann nur über Kanera Cloud gesendet werden.",
  "file too large":
    "Die Datei ist zu groß.",
  "following and reminders need a personal API key or OAuth connection":
    "Beobachten und Erinnerungen erfordern einen persönlichen API-Schlüssel oder eine OAuth-Verbindung.",
  "import columns cannot be changed now":
    "Die Spalten des Imports können jetzt nicht mehr geändert werden.",
  "import is not ready to commit":
    "Der Import ist noch nicht bereit zum Übernehmen.",
  "import not found":
    "Import nicht gefunden.",
  "imports cannot create a second board in a standalone board":
    "Importe können in einem eigenständigen Board kein zweites Board erstellen.",
  "inline media from integrations must be uploaded to Kanera before embedding":
    "Eingebettete Medien aus Integrationen müssen vor dem Einbetten zu Kanera hochgeladen werden.",
  "invalid Discord webhook url":
    "Ungültige Discord-Webhook-URL.",
  "invalid MCP service credential":
    "Ungültige MCP-Dienst-Zugangsdaten.",
  "invalid Slack incoming webhook url":
    "Ungültige URL für den eingehenden Slack-Webhook.",
  "invalid Telegram credentials":
    "Ungültige Telegram-Zugangsdaten.",
  "invalid activity cursor":
    "Ungültiger Aktivitätscursor.",
  "invalid card feed cursor":
    "Ungültiger Cursor für den Karten-Feed.",
  "invalid client credentials":
    "Ungültige Client-Zugangsdaten.",
  "invalid commentId":
    "Ungültige commentId.",
  "invalid completed cards cursor":
    "Ungültiger Cursor für erledigte Karten.",
  "invalid credentials":
    "Ungültige Zugangsdaten.",
  "invalid current password":
    "Das aktuelle Passwort ist falsch.",
  "invalid invite":
    "Ungültige Einladung.",
  "invalid notification destination url":
    "Ungültige URL für das Benachrichtigungsziel.",
  "invalid or expired MCP access token":
    "Ungültiges oder abgelaufenes MCP-Zugriffstoken.",
  "invalid or expired challenge":
    "Ungültige oder abgelaufene Challenge.",
  "invalid or expired invitation":
    "Ungültige oder abgelaufene Einladung.",
  "invalid or expired verification code":
    "Ungültiger oder abgelaufener Bestätigungscode.",
  "invalid password":
    "Falsches Passwort.",
  "invalid refresh token":
    "Ungültiges Aktualisierungstoken.",
  "invalid reset token":
    "Ungültiges Token zum Zurücksetzen.",
  "invalid source":
    "Ungültige Quelle.",
  "invalid status (expected pending|dispatched)":
    "Ungültiger Status (erwartet: pending|dispatched).",
  "invalid status":
    "Ungültiger Status.",
  "invalid verification code":
    "Ungültiger Bestätigungscode.",
  "invalid webhook url":
    "Ungültige Webhook-URL.",
  "invalid work cursor":
    "Ungültiger Arbeitscursor.",
  "invalid work-done day range":
    "Ungültiger Tageszeitraum für erledigte Arbeit.",
  "invalid work-history cursor":
    "Ungültiger Cursor für den Arbeitsverlauf.",
  "invitation already accepted":
    "Die Einladung wurde bereits angenommen.",
  "items in nested checklists do not support descriptions":
    "Punkte in verschachtelten Checklisten unterstützen keine Beschreibungen.",
  "label mapping target not found in workspace":
    "Zuordnungsziel für das Label im Arbeitsbereich nicht gefunden.",
  "label not in workspace":
    "Das Label ist nicht im Arbeitsbereich.",
  "limit must be a positive integer":
    "limit muss eine positive ganze Zahl sein.",
  "list mapping target not found in workspace":
    "Zuordnungsziel für die Liste im Arbeitsbereich nicht gefunden.",
  "list not in workspace":
    "Die Liste ist nicht im Arbeitsbereich.",
  "listId must identify a list in the monitored workspace":
    "listId muss eine Liste im überwachten Arbeitsbereich angeben.",
  "member mapping target not found in workspace":
    "Zuordnungsziel für das Mitglied im Arbeitsbereich nicht gefunden.",
  "nested checklist items do not support assignees or due dates":
    "Verschachtelte Checklistenpunkte unterstützen keine zugewiesenen Personen oder Fälligkeitsdaten.",
  "nested checklist items do not support descriptions":
    "Verschachtelte Checklistenpunkte unterstützen keine Beschreibungen.",
  "nested checklist items support only text and completion":
    "Verschachtelte Checklistenpunkte unterstützen nur Text und Erledigt-Status.",
  "no active organisation membership":
    "Keine aktive Mitgliedschaft in einer Organisation.",
  "no file uploaded":
    "Keine Datei hochgeladen.",
  "note has changed since editing started":
    "Die Notiz wurde seit Beginn der Bearbeitung geändert.",
  "note is being edited by another user":
    "Die Notiz wird gerade von einem anderen Benutzer bearbeitet.",
  "note tree contains a cycle":
    "Der Notizbaum enthält einen Zyklus.",
  "notes are disabled for this workspace":
    "Notizen sind für diesen Arbeitsbereich deaktiviert.",
  "notes can only be nested 3 levels deep":
    "Notizen können nur 3 Ebenen tief verschachtelt werden.",
  "notification destination host is not allowed":
    "Der Host des Benachrichtigungsziels ist nicht zulässig.",
  "notification destination host resolves to a blocked address":
    "Der Host des Benachrichtigungsziels verweist auf eine gesperrte Adresse.",
  "notification destination url must not contain a fragment":
    "Die URL des Benachrichtigungsziels darf kein Fragment enthalten.",
  "notification destination url must not contain credentials":
    "Die URL des Benachrichtigungsziels darf keine Zugangsdaten enthalten.",
  "notification server url must not contain a query string":
    "Die URL des Benachrichtigungsservers darf keinen Query-String enthalten.",
  "ntfy requires a server URL and topic":
    "ntfy benötigt eine Server-URL und ein Topic.",
  "one or more action checklist template ids are invalid":
    "Mindestens eine Checklisten-Vorlagen-ID der Aktion ist ungültig.",
  "one or more action label ids are invalid":
    "Mindestens eine Label-ID der Aktion ist ungültig.",
  "one or more action list ids are invalid":
    "Mindestens eine Listen-ID der Aktion ist ungültig.",
  "one or more action user ids are not assignable workspace members":
    "Mindestens eine Benutzer-ID der Aktion gehört zu keinem zuweisbaren Mitglied des Arbeitsbereichs.",
  "one or more action webhook endpoint ids are invalid":
    "Mindestens eine Webhook-Endpunkt-ID der Aktion ist ungültig.",
  "one or more card ids are not in this board":
    "Mindestens eine Karten-ID gehört nicht zu diesem Board.",
  "one or more cards were not found on this board":
    "Mindestens eine Karte wurde auf diesem Board nicht gefunden.",
  "one or more checklist item ids do not match the supplied board, card, or checklist":
    "Mindestens eine Checklistenpunkt-ID passt nicht zum angegebenen Board, zur Karte oder zur Checkliste.",
  "one or more checklists were not found on their cards":
    "Mindestens eine Checkliste wurde auf ihrer Karte nicht gefunden.",
  "one or more label ids are invalid":
    "Mindestens eine Label-ID ist ungültig.",
  "one or more set custom field ids are invalid":
    "Mindestens eine ID eines zu setzenden benutzerdefinierten Felds ist ungültig.",
  "one or more source lists are not in the source workspace":
    "Mindestens eine Quellliste ist nicht im Quell-Arbeitsbereich.",
  "one or more target lists are not in the target workspace":
    "Mindestens eine Zielliste ist nicht im Ziel-Arbeitsbereich.",
  "one or more trigger user ids are not assignable workspace members":
    "Mindestens eine Benutzer-ID des Auslösers gehört zu keinem zuweisbaren Mitglied des Arbeitsbereichs.",
  "one or more user ids are not assignable members":
    "Mindestens eine Benutzer-ID gehört zu keinem zuweisbaren Mitglied.",
  "only an owner can change owner roles":
    "Nur ein Inhaber kann Inhaberrollen ändern.",
  "only an owner can remove an owner":
    "Nur ein Inhaber kann einen Inhaber entfernen.",
  "only failed deliveries can be retried":
    "Nur fehlgeschlagene Zustellungen können wiederholt werden.",
  "only failed emails can be retried":
    "Nur fehlgeschlagene E-Mails können wiederholt werden.",
  "only failed push notifications can be retried":
    "Nur fehlgeschlagene Push-Benachrichtigungen können wiederholt werden.",
  "only failed webhook deliveries can be retried":
    "Nur fehlgeschlagene Webhook-Zustellungen können wiederholt werden.",
  "only pending emails can be cancelled":
    "Nur ausstehende E-Mails können abgebrochen werden.",
  "only pending outbox events can be cancelled":
    "Nur ausstehende Outbox-Ereignisse können abgebrochen werden.",
  "only pending outbox events can be retried":
    "Nur ausstehende Outbox-Ereignisse können wiederholt werden.",
  "only pending push notifications can be cancelled":
    "Nur ausstehende Push-Benachrichtigungen können abgebrochen werden.",
  "only pending webhook deliveries can be cancelled":
    "Nur ausstehende Webhook-Zustellungen können abgebrochen werden.",
  "only user sessions can create an organisation":
    "Nur Benutzersitzungen können eine Organisation erstellen.",
  "only user sessions can delete an organisation":
    "Nur Benutzersitzungen können eine Organisation löschen.",
  "option not found":
    "Option nicht gefunden.",
  "options are only valid for select fields":
    "Optionen sind nur für Auswahlfelder gültig.",
  "organisation is unavailable for billing":
    "Die Organisation ist für die Abrechnung nicht verfügbar.",
  "organisation membership is not active":
    "Die Mitgliedschaft in der Organisation ist nicht aktiv.",
  "organisation membership not found":
    "Mitgliedschaft in der Organisation nicht gefunden.",
  "organisation name does not match":
    "Der Name der Organisation stimmt nicht überein.",
  "organisation not found":
    "Organisation nicht gefunden.",
  "organisation owners and admins already inherit standalone board access":
    "Inhaber und Admins der Organisation erben bereits den Zugriff auf eigenständige Boards.",
  "organisation owners and admins are always workspace admins":
    "Inhaber und Admins der Organisation sind immer Admins des Arbeitsbereichs.",
  "organisation owners and admins cannot be removed from a workspace":
    "Inhaber und Admins der Organisation können nicht aus einem Arbeitsbereich entfernt werden.",
  "outbox event not found":
    "Outbox-Ereignis nicht gefunden.",
  "paid plans require trialing, active, or past_due billing status":
    "Kostenpflichtige Tarife erfordern den Abrechnungsstatus trialing, active oder past_due.",
  "parent note in different scope":
    "Die übergeordnete Notiz liegt in einem anderen Bereich.",
  "parent note not found":
    "Übergeordnete Notiz nicht gefunden.",
  "parentItemId must identify a top-level item on this card":
    "parentItemId muss einen Punkt der obersten Ebene auf dieser Karte angeben.",
  "pending invitation not found":
    "Ausstehende Einladung nicht gefunden.",
  "plan changes are only available in hosted mode":
    "Tarifänderungen sind nur im gehosteten Modus verfügbar.",
  "priority anchor is not visible":
    "Der Prioritätsanker ist nicht sichtbar.",
  "priority field must be an active select or text field in this workspace":
    "Das Prioritätsfeld muss ein aktives Auswahl- oder Textfeld in diesem Arbeitsbereich sein.",
  "provide ids to add or remove":
    "Gib die IDs an, die hinzugefügt oder entfernt werden sollen.",
  "public board card reads require listId and cardLimit; use includeCards=false for board metadata":
    "Kartenabfragen auf öffentlichen Boards erfordern listId und cardLimit. Verwende includeCards=false für Board-Metadaten.",
  "push messaging is managed by the hosted deployment":
    "Push-Nachrichten werden von der gehosteten Bereitstellung verwaltet.",
  "push notification not found":
    "Push-Benachrichtigung nicht gefunden.",
  "rate limit exceeded":
    "Anfragelimit überschritten.",
  "redirect URIs must use HTTPS, except localhost callbacks":
    "Weiterleitungs-URIs müssen HTTPS verwenden, außer bei localhost-Callbacks.",
  "redirect_uri is not registered":
    "redirect_uri ist nicht registriert.",
  "refresh token client mismatch":
    "Das Aktualisierungstoken gehört zu einem anderen Client.",
  "refresh token reuse or expiry detected":
    "Wiederverwendung oder Ablauf des Aktualisierungstokens erkannt.",
  "refresh_token is not allowed for this client":
    "refresh_token ist für diesen Client nicht zulässig.",
  "refresh_token is required":
    "refresh_token ist erforderlich.",
  "remindAt must be in the future":
    "remindAt muss in der Zukunft liegen.",
  "requested scope exceeds the service connection maximum":
    "Der angeforderte Bereich überschreitet das Maximum der Dienstverbindung.",
  "resource is required":
    "resource ist erforderlich.",
  "scratchpad page has changed since it was read":
    "Die Notizblock-Seite wurde seit dem Lesen geändert.",
  "secretAccessKey required":
    "secretAccessKey ist erforderlich.",
  "security challenge failed":
    "Die Sicherheitsprüfung ist fehlgeschlagen.",
  "security challenge required":
    "Eine Sicherheitsprüfung ist erforderlich.",
  "set custom field copy source is invalid":
    "Die Kopierquelle für das benutzerdefinierte Feld ist ungültig.",
  "set custom field value does not match field type":
    "Der Wert für das benutzerdefinierte Feld passt nicht zum Feldtyp.",
  "share target must be an active user in your organisation":
    "Das Freigabeziel muss ein aktiver Benutzer in deiner Organisation sein.",
  "since must be a cursor returned by a previous call":
    "since muss ein Cursor aus einem vorherigen Aufruf sein.",
  "smtp is configured by environment variables":
    "SMTP wird über Umgebungsvariablen konfiguriert.",
  "smtp is configured by the hosted deployment":
    "SMTP wird von der gehosteten Bereitstellung konfiguriert.",
  "smtp password required":
    "SMTP-Passwort erforderlich.",
  "smtpConfig required":
    "smtpConfig ist erforderlich.",
  "source lists must be unique":
    "Quelllisten müssen eindeutig sein.",
  "standalone board configuration must contain exactly one board":
    "Die Konfiguration eines eigenständigen Boards muss genau ein Board enthalten.",
  "standalone board import target not found":
    "Importziel für das eigenständige Board nicht gefunden.",
  "standalone boards cannot contain another board":
    "Eigenständige Boards können kein weiteres Board enthalten.",
  "start dates and the timeline are disabled for this workspace":
    "Startdaten und die Zeitachse sind für diesen Arbeitsbereich deaktiviert.",
  "storage is configured by environment variables":
    "Der Speicher wird über Umgebungsvariablen konfiguriert.",
  "storage is configured by the hosted deployment":
    "Der Speicher wird von der gehosteten Bereitstellung konfiguriert.",
  "storageConfig required":
    "storageConfig ist erforderlich.",
  "subscription limit reached":
    "Abonnementlimit erreicht.",
  "subscription not found":
    "Abonnement nicht gefunden.",
  "superadmin required":
    "Superadmin-Rechte erforderlich.",
  "support session not found":
    "Support-Sitzung nicht gefunden.",
  "switch organisation to access this resource":
    "Wechsle die Organisation, um auf diese Ressource zuzugreifen.",
  "target board must be in the same workspace":
    "Das Ziel-Board muss im selben Arbeitsbereich sein.",
  "target board must differ from current board":
    "Das Ziel-Board muss sich vom aktuellen Board unterscheiden.",
  "target checklist must have the same parent item":
    "Die Ziel-Checkliste muss denselben übergeordneten Punkt haben.",
  "target checklist not on this card":
    "Die Ziel-Checkliste ist nicht auf dieser Karte.",
  "target is not a removable board guest":
    "Das Ziel ist kein entfernbarer Board-Gast.",
  "target list not in board workspace":
    "Die Zielliste ist nicht im Arbeitsbereich des Boards.",
  "target list not in same workspace":
    "Die Zielliste ist nicht im selben Arbeitsbereich.",
  "target list not in workspace":
    "Die Zielliste ist nicht im Arbeitsbereich.",
  "target list required":
    "Zielliste erforderlich.",
  "target org not found or has no active owner to act as":
    "Zielorganisation nicht gefunden oder ohne aktiven Inhaber, in dessen Namen gehandelt werden kann.",
  "target user not found":
    "Zielbenutzer nicht gefunden.",
  "targetListId is required for cross-workspace mirrors":
    "targetListId ist für Spiegelungen zwischen Arbeitsbereichen erforderlich.",
  "targetListId must differ from source list":
    "targetListId muss sich von der Quellliste unterscheiden.",
  "telegram requires a bot token and chat id":
    "Telegram benötigt ein Bot-Token und eine Chat-ID.",
  "that is already your email address":
    "Das ist bereits deine E-Mail-Adresse.",
  "the credential that created this upload link is no longer valid":
    "Die Zugangsdaten, mit denen dieser Upload-Link erstellt wurde, sind nicht mehr gültig.",
  "the final active superadmin cannot be disabled":
    "Der letzte aktive Superadmin kann nicht deaktiviert werden.",
  "the mirror provider namespace is reserved":
    "Der Namespace des Spiegelungsanbieters ist reserviert.",
  "the notification inbox needs a personal API key or OAuth connection":
    "Der Benachrichtigungseingang erfordert einen persönlichen API-Schlüssel oder eine OAuth-Verbindung.",
  "the owner already has access":
    "Der Inhaber hat bereits Zugriff.",
  "the scratchpad needs a personal API key or OAuth connection":
    "Der Notizblock erfordert einen persönlichen API-Schlüssel oder eine OAuth-Verbindung.",
  "this GitHub installation is not accessible to the authorizing GitHub user":
    "Diese GitHub-Installation ist für den autorisierenden GitHub-Benutzer nicht zugänglich.",
  "this board mirror already exists":
    "Diese Board-Spiegelung existiert bereits.",
  "this guest must subscribe to an assigned card":
    "Dieser Gast muss eine zugewiesene Karte beobachten.",
  "this invitation was sent to a different email address":
    "Diese Einladung wurde an eine andere E-Mail-Adresse gesendet.",
  "time in progress is disabled for this workspace":
    "Zeit in Arbeit ist für diesen Arbeitsbereich deaktiviert.",
  "too many attempts; request a new code":
    "Zu viele Versuche. Fordere einen neuen Code an.",
  "triggerCustomFieldId and triggerCustomFieldValue are required":
    "triggerCustomFieldId und triggerCustomFieldValue sind erforderlich.",
  "triggerDaysBefore is required":
    "triggerDaysBefore ist erforderlich.",
  "in-progress limit field must be a number field":
    "Das Limitfeld für die Zeit in Arbeit muss ein Zahlenfeld sein.",
  "triggerCustomFieldId is required":
    "triggerCustomFieldId ist erforderlich.",
  "triggerThresholdAmount is required":
    "triggerThresholdAmount ist erforderlich.",
  "triggerThresholdUnit is required":
    "triggerThresholdUnit ist erforderlich.",
  "triggerLabelId is required":
    "triggerLabelId ist erforderlich.",
  "triggerListId is required":
    "triggerListId ist erforderlich.",
  "triggerUserIds is required":
    "triggerUserIds ist erforderlich.",
  "unknown event":
    "Unbekanntes Ereignis.",
  "unknown option for custom field trigger":
    "Unbekannte Option für den Feld-Auslöser.",
  "unknown option for set custom field action":
    "Unbekannte Option für die Aktion „Benutzerdefiniertes Feld setzen“.",
  "unknown option for this field":
    "Unbekannte Option für dieses Feld.",
  "unknown or revoked OAuth client":
    "Unbekannter oder widerrufener OAuth-Client.",
  "unsubscribe link is invalid":
    "Der Abmeldelink ist ungültig.",
  "unsupported OAuth resource":
    "Nicht unterstützte OAuth-Ressource.",
  "unsupported OAuth scope":
    "Nicht unterstützter OAuth-Bereich.",
  "unsupported delivery mode":
    "Nicht unterstützter Zustellmodus.",
  "unsupported file type":
    "Nicht unterstützter Dateityp.",
  "unsupported file type; pass a supported mimeType or a file name with a supported extension":
    "Nicht unterstützter Dateityp. Gib einen unterstützten mimeType oder einen Dateinamen mit unterstützter Endung an.",
  "unsupported grant_type":
    "Nicht unterstützter grant_type.",
  "upload a CSV file":
    "Lade eine CSV-Datei hoch.",
  "upload a Kanera board JSON export":
    "Lade einen Kanera-Board-Export im JSON-Format hoch.",
  "upload a Trello JSON export":
    "Lade einen Trello-Export im JSON-Format hoch.",
  "upload body is empty":
    "Der Upload ist leer.",
  "upload link is invalid, expired, or already used; create a new one":
    "Der Upload-Link ist ungültig, abgelaufen oder wurde bereits verwendet. Erstelle einen neuen.",
  "use /billing/checkout to start a Stripe checkout session":
    "Verwende /billing/checkout, um eine Stripe-Checkout-Sitzung zu starten.",
  "use /billing/portal to manage or cancel a Stripe subscription":
    "Verwende /billing/portal, um ein Stripe-Abonnement zu verwalten oder zu kündigen.",
  "use add/remove for multi-value fields":
    "Verwende add/remove für Felder mit mehreren Werten.",
  "use the leave organisation action to remove yourself":
    "Verwende die Aktion „Organisation verlassen“, um dich selbst zu entfernen.",
  "user is already a board member":
    "Der Benutzer ist bereits Mitglied des Boards.",
  "user is already a workspace member":
    "Der Benutzer ist bereits Mitglied des Arbeitsbereichs.",
  "user is not a workspace member":
    "Der Benutzer ist kein Mitglied des Arbeitsbereichs.",
  "user is not visible in the selected work scope":
    "Der Benutzer ist im ausgewählten Arbeitsumfang nicht sichtbar.",
  "user not found":
    "Benutzer nicht gefunden.",
  "users already associated with this organisation cannot accept board guest invites":
    "Benutzer, die bereits mit dieser Organisation verbunden sind, können keine Gasteinladungen für Boards annehmen.",
  "users already in this organisation cannot accept board guest invites":
    "Benutzer, die bereits zu dieser Organisation gehören, können keine Gasteinladungen für Boards annehmen.",
  "variant must be original, cover, or thumbnail":
    "variant muss original, cover oder thumbnail sein.",
  "verification code required":
    "Bestätigungscode erforderlich.",
  "webhook not found":
    "Webhook nicht gefunden.",
  "webhook requires a URL and signing secret":
    "Der Webhook benötigt eine URL und ein Signatur-Secret.",
  "webhook url host is not allowed":
    "Der Host der Webhook-URL ist nicht zulässig.",
  "webhook url host resolves to a blocked address":
    "Der Host der Webhook-URL verweist auf eine gesperrte Adresse.",
  "webhook url must use http(s)":
    "Die Webhook-URL muss http(s) verwenden.",
  "webhook url must use https":
    "Die Webhook-URL muss https verwenden.",
  "work view not found":
    "Arbeitsansicht nicht gefunden.",
  "work-done day cannot be in the future":
    "Der Tag für erledigte Arbeit darf nicht in der Zukunft liegen.",
  "work-history cursor does not match this query":
    "Der Cursor für den Arbeitsverlauf passt nicht zu dieser Abfrage.",
  "workspace must be a standard workspace":
    "Der Arbeitsbereich muss ein Standard-Arbeitsbereich sein.",
  "workspace name does not match":
    "Der Name des Arbeitsbereichs stimmt nicht überein.",
  "workspace not found":
    "Arbeitsbereich nicht gefunden.",
  "organisation admins already have access to every board": "Organisationsadmins haben bereits Zugriff auf jedes Board.",
  "duplicate board in invite": "Ein Board ist in der Einladung doppelt angegeben.",
  "board not in your organisation": "Das Board gehört nicht zu deiner Organisation.",
  "workspace not in your organisation":
    "Der Arbeitsbereich gehört nicht zu deiner Organisation.",
  "write-capable credential required":
    "Zugangsdaten mit Schreibrechten erforderlich.",
  "you are already a member of this organisation":
    "Du bist bereits Mitglied dieser Organisation.",
  "you cannot disable your own account":
    "Du kannst dein eigenes Konto nicht deaktivieren.",
  "you cannot reset your own MFA":
    "Du kannst deine eigene MFA nicht zurücksetzen.",
  "your membership of this organisation is suspended":
    "Deine Mitgliedschaft in dieser Organisation ist gesperrt.",
  "validation failed":
    "Die Validierung ist fehlgeschlagen.",
  "internal error":
    "Ein interner Fehler ist aufgetreten.",
  "forbidden":
    "Dafür hast du keine Berechtigung.",
  "not found":
    "Nicht gefunden.",
  "conflict":
    "Es ist ein Konflikt aufgetreten.",
  "bad request":
    "Ungültige Anfrage.",
  "unauthorized":
    "Nicht autorisiert.",
  "web push is not configured":
    "Web-Push ist nicht konfiguriert.",
  "push messages are disabled for this organisation":
    "Push-Nachrichten sind für diese Organisation deaktiviert.",
  "provide dueDateLocalDate when setting dueDateSlot":
    "Gib dueDateLocalDate an, wenn du dueDateSlot setzt.",
  "cannot leave as the last owner":
    "Du kannst als letzter Inhaber nicht austreten.",
  "cannot remove the last owner":
    "Der letzte Inhaber kann nicht entfernt werden.",
  "notification destination url must use http(s)":
    "Die URL des Benachrichtigungsziels muss http(s) verwenden.",
  "notification destination url must use https":
    "Die URL des Benachrichtigungsziels muss https verwenden.",
  "invalid authorization code":
    "Ungültiger Autorisierungscode.",
  "authorization grant is revoked":
    "Die Autorisierung wurde widerrufen.",
  "Request body is too large":
    "Der Anfrageinhalt ist zu groß.",
  "Unsupported Media Type":
    "Nicht unterstützter Medientyp.",
  "Request body size did not match Content-Length":
    "Die Größe des Anfrageinhalts stimmt nicht mit Content-Length überein.",
  "Body cannot be empty when content-type is set to 'application/json'":
    "Der Inhalt darf nicht leer sein, wenn content-type 'application/json' ist.",
  "Body is not valid JSON but content-type is set to 'application/json'":
    "Der Inhalt ist kein gültiges JSON, obwohl content-type 'application/json' ist.",
  "Your plan's boards limit has been reached. Upgrade to add more.":
    "Das Board-Limit deines Tarifs ist erreicht. Führe ein Upgrade durch, um weitere hinzuzufügen.",
  "Your plan's members limit has been reached. Upgrade to add more.":
    "Das Mitglieder-Limit deines Tarifs ist erreicht. Führe ein Upgrade durch, um weitere hinzuzufügen.",
  "Your plan's enabled automations limit has been reached. Upgrade to add more.":
    "Das Limit für aktivierte Automatisierungen deines Tarifs ist erreicht. Führe ein Upgrade durch, um weitere hinzuzufügen.",
  "This organisation is on the Free plan, which allows your AI agents and API keys {limit} requests per second on its boards, and the request queue is full. Retry shortly; Kanera Pro raises these limits.":
    "Diese Organisation nutzt den Free-Tarif, der deinen KI-Agenten und API-Schlüsseln {limit} Anfragen pro Sekunde auf ihren Boards erlaubt, und die Anfragewarteschlange ist voll. Versuche es gleich noch einmal; Kanera Pro erhöht diese Limits.",
  "This organisation is on the Free plan, which allows your AI agents and API keys {limit} requests per minute on its boards. Retry shortly; Kanera Pro raises these limits.":
    "Diese Organisation nutzt den Free-Tarif, der deinen KI-Agenten und API-Schlüsseln {limit} Anfragen pro Minute auf ihren Boards erlaubt. Versuche es gleich noch einmal; Kanera Pro erhöht diese Limits.",
  "{field} not found":
    "{field} nicht gefunden.",
  "{type} anchor not found":
    "{type}-Anker nicht gefunden.",
  "{provider} requires a webhook url":
    "{provider} benötigt eine Webhook-URL.",
  "This setup cannot be saved as a template: {field} {problem}":
    "Diese Konfiguration kann nicht als Vorlage gespeichert werden: {field} {problem}",
  "Organisations can have up to {max} saved templates. Delete or replace one first.":
    "Organisationen können bis zu {max} gespeicherte Vorlagen haben. Lösche oder ersetze zuerst eine.",
  "CSV column {column} does not exist":
    "CSV-Spalte {column} existiert nicht.",
  "CSV exceeds the {max} column limit":
    "Die CSV-Datei überschreitet das Limit von {max} Spalten.",
  "CSV exceeds the {max} row limit":
    "Die CSV-Datei überschreitet das Limit von {max} Zeilen.",
  "File is too large. The maximum file size is {size}.":
    "Die Datei ist zu groß. Die maximale Dateigröße beträgt {size}.",
  "Workspaces can have up to {max} automations. Contact support if you need more.":
    "Arbeitsbereiche können bis zu {max} Automatisierungen haben. Wende dich an den Support, wenn du mehr brauchst.",
  "Your organisation has used its {quota} storage allowance. Upgrade the plan or remove files to upload more.":
    "Deine Organisation hat ihr Speicherkontingent von {quota} aufgebraucht. Führe ein Upgrade durch oder entferne Dateien, um mehr hochzuladen.",
  "a priority queue holds at most {max} cards":
    "Eine Prioritätenliste enthält höchstens {max} Karten.",
  "a scratchpad holds at most {max} pages":
    "Ein Notizblock enthält höchstens {max} Seiten.",
  "a scratchpad holds at most {max} pages; capture to an existing page title":
    "Ein Notizblock enthält höchstens {max} Seiten. Erfasse stattdessen unter dem Titel einer vorhandenen Seite.",
  "automation action checklist template not found: {name}":
    "Checklisten-Vorlage der Automatisierungsaktion nicht gefunden: {name}",
  "automation action custom field not found: {name}":
    "Benutzerdefiniertes Feld der Automatisierungsaktion nicht gefunden: {name}",
  "automation action custom field option not found: {name}":
    "Option des benutzerdefinierten Felds der Automatisierungsaktion nicht gefunden: {name}",
  "automation action label not found: {name}":
    "Label der Automatisierungsaktion nicht gefunden: {name}",
  "automation action list not found: {name}":
    "Liste der Automatisierungsaktion nicht gefunden: {name}",
  "automation trigger label not found: {name}":
    "Label des Automatisierungsauslösers nicht gefunden: {name}",
  "automation trigger list not found: {name}":
    "Liste des Automatisierungsauslösers nicht gefunden: {name}",
  "starter card checklist template not found: {name}":
    "Checklisten-Vorlage der Startkarte nicht gefunden: {name}",
  "starter card label not found: {name}":
    "Label der Startkarte nicht gefunden: {name}",
  "starter card list not found: {name}":
    "Liste der Startkarte nicht gefunden: {name}",
  "bulk delete only removes comments you authored; not authored by you: {ids}":
    "Beim Massenlöschen werden nur deine eigenen Kommentare entfernt. Nicht von dir verfasst: {ids}",
  "cannot delete the last owner of {orgName}":
    "Der letzte Inhaber von {orgName} kann nicht gelöscht werden.",
  "cards[{index}]: {message}":
    "cards[{index}]: {message}",
  "comments not found on this board: {ids}":
    "Kommentare auf diesem Board nicht gefunden: {ids}",
  "could not parse CSV: {reason}":
    "CSV konnte nicht gelesen werden: {reason}",
  "could not parse Kanera JSON: {reason}":
    "Kanera-JSON konnte nicht gelesen werden: {reason}",
  "could not parse Trello JSON: {reason}":
    "Trello-JSON konnte nicht gelesen werden: {reason}",
  "expected {type} value":
    "Wert vom Typ {type} erwartet.",
  "invalid {provider} credentials":
    "Ungültige {provider}-Zugangsdaten.",
  "remindAt must be within {days} days":
    "remindAt muss innerhalb der nächsten {days} Tage liegen.",
  "this attachment has no {variant} image":
    "Dieser Anhang hat kein {variant}-Bild.",
  "a card cannot be related to itself": "Eine Karte kann nicht mit sich selbst verknüpft werden.",
  "a completed card cannot block another card": "Eine erledigte Karte kann keine andere Karte blockieren.",
  "cards must be in the same workspace to be related": "Karten müssen im selben Arbeitsbereich liegen, um verknüpft zu werden.",
  "relation not found": "Beziehung nicht gefunden.",
  "this relation would create a blocking cycle": "Diese Beziehung würde einen Blockierungszyklus erzeugen.",
  "This sign-in has expired. Start again.":
    "Diese Anmeldung ist abgelaufen. Beginne erneut.",
  "This sign-in can't create an account.":
    "Mit dieser Anmeldung kann kein Konto erstellt werden.",
  "This sign-in can't be linked to your account.":
    "Diese Anmeldung kann nicht mit deinem Konto verbunden werden.",
  "Set a password or connect another sign-in method before removing this one.":
    "Lege ein Passwort fest oder verbinde eine andere Anmeldemethode, bevor du diese entfernst.",
  "confirm with your current password":
    "Bestätige mit deinem aktuellen Passwort.",
  "sign-in provider not available":
    "Anmeldeanbieter nicht verfügbar.",
  "sign-in method not found":
    "Anmeldemethode nicht gefunden.",
  "only spreadsheet imports have sheets":
    "Nur Tabellenimporte haben Blätter",
  "could not read the spreadsheet":
    "Die Tabelle konnte nicht gelesen werden",
  "spreadsheet did not contain any rows":
    "Die Tabelle enthielt keine Zeilen",
  "spreadsheet exceeds the {max} row limit":
    "Die Tabelle überschreitet die Grenze von {max} Zeilen",
  "spreadsheet exceeds the {max} column limit":
    "Die Tabelle überschreitet die Grenze von {max} Spalten",
  "sheet {name} was not found in the spreadsheet":
    "Das Blatt {name} wurde in der Tabelle nicht gefunden",
  "enter an Azure DevOps organization name or URL":
    "Gib den Namen oder die URL einer Azure DevOps-Organisation ein",
  "this project has no work items to import":
    "Dieses Projekt enthält keine Arbeitselemente zum Importieren",
  "the selected lists have no tasks to import":
    "Die ausgewählten Listen enthalten keine Aufgaben zum Importieren",
  "the selected lists have more than {max} tasks":
    "Die ausgewählten Listen enthalten mehr als {max} Aufgaben",
  "the project has more than {max} items":
    "Das Projekt enthält mehr als {max} Elemente",
  "the project has no items this token can read":
    "Das Projekt enthält keine Elemente, die dieses Token lesen kann",
  "could not read from the connected service; try again in a few minutes":
    "Der verbundene Dienst konnte nicht gelesen werden. Versuche es in ein paar Minuten erneut",
  "there was nothing to import":
    "Es gab nichts zu importieren",
  "the requested item was not found in the connected service":
    "Das angeforderte Element wurde im verbundenen Dienst nicht gefunden",
  "the access token was rejected; check it is correct, unexpired and has read access":
    "Das Zugriffstoken wurde abgelehnt. Prüfe, ob es korrekt und nicht abgelaufen ist und Lesezugriff hat",
  "the analysis was interrupted; start the import again":
    "Die Analyse wurde unterbrochen. Starte den Import erneut",
  "organisation unavailable":
    "Organisation nicht verfügbar.",
  "Single sign-on isn't set up for this email domain.":
    "Für diese E-Mail-Domain ist kein Single Sign-on eingerichtet.",
  "Couldn't reach your organisation's identity provider. Try again, or ask an admin to check the single sign-on settings.":
    "Der Identitätsanbieter deiner Organisation ist nicht erreichbar. Versuche es erneut oder bitte einen Admin, die Single-Sign-on-Einstellungen zu prüfen.",
  "This organisation requires single sign-on. Continue with SSO to sign in.":
    "Diese Organisation erfordert Single Sign-on. Fahre mit SSO fort, um dich anzumelden.",
  "invalid identity provider url":
    "Ungültige URL des Identitätsanbieters.",
  "identity provider url must use https":
    "Die URL des Identitätsanbieters muss https verwenden.",
  "identity provider host is not allowed":
    "Der Host des Identitätsanbieters ist nicht zulässig.",
  "A client secret is required.":
    "Ein Client-Secret ist erforderlich.",
  "Turn on single sign-on and verify a domain before requiring it.":
    "Aktiviere Single Sign-on und verifiziere eine Domain, bevor du es verpflichtend machst.",
  "Sign in with single sign-on before requiring it, so you can't lock yourself out.":
    "Melde dich mit Single Sign-on an, bevor du es verpflichtend machst, damit du dich nicht selbst aussperrst.",
  "Couldn't reach the identity provider. Check the issuer URL.":
    "Der Identitätsanbieter ist nicht erreichbar. Prüfe die Issuer-URL.",
  "single sign-on is not set up":
    "Single Sign-on ist nicht eingerichtet.",
  "An organisation can add up to 50 domains.":
    "Eine Organisation kann bis zu 50 Domains hinzufügen.",
  "This domain has already been added.":
    "Diese Domain wurde bereits hinzugefügt.",
  "domain not found":
    "Domain nicht gefunden.",
  "Another organisation has already verified this domain.":
    "Eine andere Organisation hat diese Domain bereits verifiziert.",
  "The verification record wasn't found yet. DNS changes can take a while to appear.":
    "Der Verifizierungseintrag wurde noch nicht gefunden. Es kann eine Weile dauern, bis DNS-Änderungen sichtbar werden.",
  "Single sign-on is available on Pro. Upgrade to set it up.":
    "Single Sign-on ist mit Pro verfügbar. Führe ein Upgrade durch, um es einzurichten.",
  "Your organisation requires an email address in one of its verified domains.":
    "Deine Organisation verlangt eine E-Mail-Adresse in einer ihrer verifizierten Domains.",
  "The identity provider does not support this token endpoint authentication method.":
    "Der Identitätsanbieter unterstützt diese Authentifizierungsmethode am Token-Endpunkt nicht.",
  "no single sign-on link for that email address":
    "Für diese E-Mail-Adresse gibt es keine Single-Sign-on-Verknüpfung.",
  "Your plan's repeating cards limit has been reached. Upgrade to add more.": "Das Limit deines Tarifs für wiederkehrende Karten ist erreicht. Führe ein Upgrade durch, um weitere hinzuzufügen.",
  "the rule ends before it would create a card": "Die Regel endet, bevor sie eine Karte erstellen würde",
  "list is not in this workspace": "Die Liste gehört nicht zu diesem Arbeitsbereich",
  "that month does not have this day": "Diesen Tag gibt es in diesem Monat nicht",
};

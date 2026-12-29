# TanaShift

Application web en temps réel de suivi de production et de pointage d’équipe pour les assistants virtuels (VA) travaillant en shifts de jour et de nuit à Antananarivo (`Indian/Antananarivo`, UTC+03:00 toute l’année).

Interface 100 % en français, responsive (ordinateur et mobile), sans données fictives en dur.

---

## Architecture Firebase connectée

L’application est reliée au projet Firebase **`tanashift-638f2`** :

- **Projet Firebase** : `tanashift-638f2`
- **Base Cloud Firestore** : `ai-studio-tanashift-29f3c0b5-d5aa-4cf0-ae4d-ae60ffd01be3` (configurée explicitement dans `firebase-applet-config.json`)
- **Authentification** : Firebase Authentication — **Email / Mot de passe uniquement** (pas de connexion Google).
- **Temps réel** : écouteurs Firestore `onSnapshot` filtrés par rôle et par utilisateur.
- **Horodatage serveur** : toutes les heures de début, pauses, reprises, fins de shift, créations et corrections utilisent `serverTimestamp()` validé par `request.time` dans `firestore.rules`.
- **Instance Firebase secondaire** : lors de la création d’un compte VA depuis l’espace management, une instance secondaire en mémoire (`inMemoryPersistence`) est utilisée pour ne **jamais** déconnecter l’administrateur.
- **Exports** : CSV (UTF-8 BOM, séparateur `;`) et Excel (`.xlsx`) multi-onglets via SheetJS (`xlsx`).

---

## Activation manuelle obligatoire dans la console Firebase

1. Ouvrez la console Firebase du projet **`tanashift-638f2`**.
2. Allez dans **Authentication → Méthode de connexion**.
3. Activez **Adresse e-mail / Mot de passe** (laissez Google désactivé si vous n’en voulez pas).
4. Enregistrez.

> **Important** : tant que la méthode *Adresse e-mail / Mot de passe* n’est pas activée dans la console, la connexion affichera un message vous invitant à l’activer.

---

## Création du premier administrateur

1. Dans la console Firebase, ouvrez **Authentication → Utilisateurs → Ajouter un utilisateur**.
2. Créez votre compte administrateur avec votre email et un mot de passe robuste (minimum 8 caractères), puis copiez son **UID**.
3. Ouvrez **Cloud Firestore** (sélectionnez la base **`ai-studio-tanashift-29f3c0b5-d5aa-4cf0-ae4d-ae60ffd01be3`**).
4. Créez la collection `users`, puis un document ayant pour **ID exact l’UID** copié, avec les champs suivants :
   - `id` : string (= UID)
   - `name` : string (ex. `"Administrateur"`)
   - `email` : string (ex. `"admin@entreprise.com"`)
   - `role` : string (`"admin"`)
   - `active` : boolean (`true`)
   - `shiftType` : string (`"jour"`)
   - `plannedStart` : string (`"08:00"`)
   - `plannedDurationMinutes` : number (`480`)
   - `allowedPauseMinutes` : number (`30`)
   - `allowedLunchMinutes` : number (`60`)
   - `hourlyTargetAccounts` : number (`0`)
   - `hourlyTargetPosts` : number (`0`)
   - `createdAt` : timestamp (date actuelle)
   - `updatedAt` : timestamp (date actuelle)
   - `lastLoginAt` : null
5. Connectez-vous ensuite dans **TanaShift** avec cet email et ce mot de passe.

*(Note : si l’email vérifié `mjeamis@gmail.com` se connecte sans document `users/{uid}`, l’application crée automatiquement son profil `admin`.)*

---

## Sécurité et fichiers livrés

- **`firestore.rules`** (déployé sur `tanashift-638f2` et validé avec `@firebase/eslint-plugin-security-rules`) :
  - Filet de sécurité par défaut (`allow read, write: if false`).
  - Séparation stricte `admin` / `va` : un VA ne voit et ne modifie que ses propres sessions/production, ne peut changer ni son `role`, ni `active`, ni ses objectifs, ni ses horodatages passés, ni supprimer de données.
  - Un compte désactivé (`active: false`) perd immédiatement tout accès côté Firestore et est déconnecté en direct.
  - Sous-collections sécurisées : `/sessions/{sessionId}/breaks/{breakId}` et `/sessions/{sessionId}/corrections/{correctionId}`.
  - Détection de doublons anonymisée via `/usernameIndex/{hashId}` (aucune fuite d’email ni de nom entre VA).
  - Aucun mot de passe de compte produit n’est accepté (`keys().hasOnly(...)`).
  - Liens de posts limités à `http://` ou `https://`.
  - Journal d’audit immuable `/auditLogs/{logId}` réservé aux administrateurs.
- **`firestore.indexes.json`** : index composites nécessaires aux requêtes filtrées par `userId`, `shiftDate` et `sessionId`.
- **`firebase-blueprint.json`**, **`security_spec.md`**, **`firestore.rules.test.ts`** : schéma de référence et 12 cas de tests de sécurité (« Dirty Dozen »).

> **Revue recommandée** : pensez à relire et ajuster `firestore.rules` avant un partage large de l’application.

---

## Installation et commandes

```bash
npm install
npm run dev      # Développement (port 3000, avec /api/time)
npm run lint     # Vérification TypeScript
npm run build    # Compilation production
npm start        # Démarrage production
```

Pour déployer manuellement les règles et index avec Firebase CLI si besoin :
```bash
firebase deploy --only firestore:rules,firestore:indexes --project tanashift-638f2
```

---

## Guide VA

1. **Connexion** : email et mot de passe fournis par l’admin.
2. **Pointage (`Mon pointage`)** : **Début de shift**, **Pause**, **Déjeuner**, **Reprendre**, **Fin de shift** (une seule session ouverte par VA, horodatage serveur, alerte visuelle de dépassement, état conservé après rechargement).
3. **Shift de nuit** : un shift passant minuit reste une seule session rattachée à sa date de début à Antananarivo.
4. **Production** : saisie des comptes créés (sans **jamais** saisir de mot de passe) avec signalement des doublons, et saisie des posts faits.
5. **Fin de shift obligatoire** : résumé, difficultés et commentaire facultatif avant clôture.
6. **Historique (`Mon historique`)** : consultation et export CSV/Excel de ses propres sessions.

---

## Guide Management (Admin)

1. **Tableau de bord en direct** : statut temps réel, dépassements, heures supplémentaires, matrice heure par heure vert/orange/rouge (shifts de jour et de nuit), filtres date/shift/VA et édition directe des objectifs.
2. **Sessions & pointages** : détail horaire (`Début à`, `Pauses & reprises`, `Fin à`, `Travaillé`), alerte des sessions non clôturées, chronologie complète et correction motivée avec trace.
3. **Production & retours** : onglets **Comptes**, **Posts**, **Retours** et filtre **Doublons uniquement**.
4. **Équipe & accès** : création de comptes VA via instance Firebase secondaire (sans déconnecter l’admin), modification des shifts/objectifs, envoi d’un email Firebase de réinitialisation de mot de passe, désactivation/réactivation immédiate et **Journal d’audit**.
5. **Historique & exports** : bilan par période/VA, export CSV et Excel multi-onglets (`Bilan sessions`, `Comptes créés`, `Posts faits`), et suppression réservée à l’admin avec proposition d’export préalable, motif obligatoire et confirmation.

---

## Sauvegarde, conservation et transfert

- **Aucune suppression automatique** : vos données restent dans Firestore (minimum 3 mois garantis tant qu’elles ne sont pas supprimées manuellement).
- **Sauvegarde conseillée** : effectuez un export Excel mensuel depuis **Historique & exports** (et activez les sauvegardes planifiées Firestore dans Google Cloud si vous passez sur un plan Blaze).
- **Transfert de propriété** : transférez le dépôt Git au repreneur et ajoutez son compte Google en tant que **Propriétaire (Owner)** dans *Console Firebase → Paramètres du projet → Utilisateurs et autorisations*.

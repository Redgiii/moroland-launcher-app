# Moroland Launcher

Launcher du serveur Minecraft moddé **Moroland** (Java Edition 1.20.1, Forge). Site : https://www.moroland.fr/

*Open-source launcher for the Moroland community server. Not affiliated with Mojang or Microsoft.*

## Ce qu'il fait
- Connexion avec le compte Microsoft du joueur (un compte possédant Minecraft Java Edition est obligatoire).
- Synchronise le modpack à partir d'un `manifest.json` (vérification SHA-1), installe Java 21 et Forge.
- Gestion de la RAM, des skins et des capes, mise à jour automatique du launcher.

## Développement
```
npm ci
npm start
npm run dist
```

Publier une mise à jour du pack : `npm run manifest -- <dossier-pack> <url-pack> --version X.Y.Z`, puis pousser le dépôt du pack.

## Confidentialité
- Le launcher n'a ni publicité, ni boutique, ni statistiques.
- Pendant une partie, le statut « Joue à Moroland » est envoyé à l'application Discord ouverte sur le PC (désactivable dans les paramètres).
- Le jeton de connexion reste sur le PC du joueur (`%APPDATA%\.moroland`).
- Connexions réseau : Microsoft / Xbox / Minecraft (connexion et skins), GitHub (modpack et mises à jour), sources officielles de Java, Forge et Minecraft, et le serveur Moroland.

## Téléchargement
Installateur Windows : [dernière version](https://github.com/Redgiii/moroland-pack/releases/tag/launcher). Désinstallation depuis les « Applications installées » de Windows.

## Code signing policy
La signature via SignPath Foundation est demandée (décembre 2026) mais pas encore acceptée : les installateurs actuels ne sont **pas signés**.
Après acceptation : *Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).*

- Auteur, relecteur et approbateur des signatures : [@Redgiii](https://github.com/Redgiii).
- Privacy : this program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. See « Confidentialité » above for the services it contacts.

## Licence
Code sous licence [MIT](LICENSE). Composants tiers : [skinview3d](https://github.com/bs-community/skinview3d) (MIT), police [Outfit](https://github.com/Outfitio/Outfit-Fonts) (SIL OFL 1.1).
Le nom et le logo « Moroland » identifient le serveur : merci de ne pas les réutiliser pour un autre projet.

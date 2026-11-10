# OpenHotline pour Android

Appli Android native, sans Google ni Firebase. Elle comprend deux parties :

- **L'appli web de la hotline**, affichée dans une WebView.
- **Un service toujours connecté au serveur OpenHotline** (`CallService.java`). C'est notre serveur de notifications auto-hébergé. Quand un appel arrive, il fait sonner le téléphone en plein écran, même verrouillé.

## Ce qui se passe quand un appel arrive

1. Le serveur prévient le service par la connexion WebSocket qu'il garde ouverte.
2. Le téléphone sonne : notification d'appel, écran plein si le téléphone est verrouillé.
3. L'agent appuie sur **Décrocher**. L'appli s'ouvre et se connecte à la ligne. Elle demande ensuite l'appel au serveur (`POST /calls/claim`), qui lui transfère l'appelant (contexte `[claim]` d'Asterisk). L'appli décroche toute seule.
4. Si un collègue décroche avant, la sonnerie s'arrête sur le téléphone.

L'appelant entend sonner pendant la durée réglée dans *Réglages* (25 s par défaut). Ensuite, il tombe sur l'annonce et la messagerie.

## Compiler

Il faut Android Studio, ou au minimum le SDK Android et un JDK 17 ou plus.

```bash
cd mobile/android
```

```bash
./gradlew assembleRelease
```

L'APK est produit dans `app/build/outputs/apk/release/app-release.apk`. Le script `scripts/build-livrables.sh` le copie dans `livrables/OpenHotline.apk`, d'où le serveur le propose au téléchargement.

## Clé de signature : à conserver précieusement

Android n'installe une mise à jour que si elle est signée avec **la même clé** que la version déjà installée. La clé de la société est le fichier `openhotline-release.jks`, accompagné de `keystore.properties` qui contient son mot de passe. Ces deux fichiers sont exclus de Git.

- **Sauvegardez-les** dans le gestionnaire de mots de passe de l'entreprise.
- Si la clé est perdue, chaque utilisateur devra désinstaller puis réinstaller l'appli.

Pour créer une nouvelle clé :

```bash
keytool -genkeypair -keystore openhotline-release.jks -alias openhotline -keyalg RSA -keysize 4096 -validity 36500
```

Ensuite, créez `keystore.properties` sur ce modèle :

```properties
storeFile=openhotline-release.jks
storePassword=...
keyAlias=openhotline
keyPassword=...
```

## Installation sur un téléphone

1. Sur le téléphone, ouvrir `https://VOTRE-DOMAINE/telechargements/OpenHotline.apk` et autoriser l'installation d'applis de source inconnue.
2. Ouvrir OpenHotline, saisir l'adresse du serveur, puis se connecter.
3. Accepter les demandes qui suivent, sinon le téléphone ne sonnera pas quand il est verrouillé :
   - **Micro** et **Notifications** ;
   - **Ignorer l'optimisation de batterie** ;
   - **Notifications plein écran** (Android 14 et suivants).
4. Sur **Xiaomi, Huawei, Oppo ou Samsung**, autoriser aussi le démarrage automatique et désactiver la mise en veille de l'appli. La procédure de chaque marque est décrite sur https://dontkillmyapp.com.

La notification discrète « OpenHotline – Prêt à recevoir les appels » doit rester affichée : elle montre que le service est connecté.

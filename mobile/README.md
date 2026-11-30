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

L'APK est produit dans `app/build/outputs/apk/release/app-release.apk`. Le script `scripts/build-livrables.sh` le copie dans `livrables/OpenHotline.apk`, d'où le serveur le propose au téléchargement. Sans ce fichier, le serveur renvoie vers l'APK de la dernière release GitHub (voir le README principal).

## Clé de signature : à conserver précieusement

Android n'installe une mise à jour que si elle est signée avec **la même clé** que la version déjà installée, et pour le même identifiant d'appli.

**Applis standard (releases du projet).** Elles sont signées avec la clé du projet, `openhotline-release.jks` (alias `openhotline`, certificat `CN=OpenHotline`, RSA 4096, valable 30 ans), décrite par `keystore.properties` qui contient son mot de passe. Les deux fichiers sont dans `mobile/android/`, exclus de Git (`*.jks`, `keystore*.properties`).

- **Sauvegardez-les** hors de la machine de build (gestionnaire de mots de passe).
- Si la clé est perdue, chaque utilisateur devra désinstaller puis réinstaller l'appli.
- Les APK signés avant le changement de nom (certificat `CN=TrustCall`) ne se mettent pas à jour vers ceux signés avec cette clé : désinstaller, puis installer.

**Build personnalisé (votre propre clé).** Une appli à la marque (`BRAND_ID`, voir le README principal) se signe avec votre clé, jamais avec celle du projet. Créez-la une fois et gardez-la pour toutes les mises à jour :

```bash
keytool -genkeypair -keystore ma-hotline.jks -storetype PKCS12 -alias ma-hotline -keyalg RSA -keysize 4096 -validity 10958 -dname "CN=Ma Hotline"
```

Puis un fichier `.properties` sur ce modèle (`storeFile` est relatif au dossier de ce fichier ; avec PKCS12, les deux mots de passe sont identiques) :

```properties
storeFile=ma-hotline.jks
storePassword=...
keyAlias=ma-hotline
keyPassword=...
```

Indiquez-le au build, ou nommez-le `mobile/android/keystore.properties` :

```bash
KEYSTORE_PROPERTIES=chemin/vers/ma-hotline.properties BRAND_NAME="Ma Hotline" BRAND_ID=fr.exemple.hotline bash scripts/build-livrables.sh
```

```bash
./gradlew assembleRelease -PkeystoreProperties=chemin/vers/ma-hotline.properties
```

Sans fichier de clé, l'APK est signé avec la clé de debug d'Android Studio (tests seulement).

**Passkeys dans l'appli.** Le serveur doit connaître l'identifiant de l'appli et l'empreinte SHA-256 de son certificat : `ANDROID_PACKAGE` et `ANDROID_CERT_SHA256` (voir `.env.example`). Empreinte : `keytool -list -v -keystore ma-hotline.jks`, ou `apksigner verify --print-certs OpenHotline.apk`.

## Installation sur un téléphone

1. Sur le téléphone, ouvrir la page de connexion de la hotline et toucher *Installer l'appli : Android* (`https://VOTRE-DOMAINE/api/telechargements/android`), puis autoriser l'installation d'applis de source inconnue.
2. Ouvrir OpenHotline, saisir l'adresse du serveur, puis se connecter.
3. Accepter les demandes qui suivent, sinon le téléphone ne sonnera pas quand il est verrouillé :
   - **Micro** et **Notifications** ;
   - **Ignorer l'optimisation de batterie** ;
   - **Notifications plein écran** (Android 14 et suivants).
4. Sur **Xiaomi, Huawei, Oppo ou Samsung**, autoriser aussi le démarrage automatique et désactiver la mise en veille de l'appli. La procédure de chaque marque est décrite sur https://dontkillmyapp.com.

La notification discrète « OpenHotline – Prêt à recevoir les appels » doit rester affichée : elle montre que le service est connecté.

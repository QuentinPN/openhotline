import java.util.Properties

plugins {
    id("com.android.application")
}

// Clé de signature (voir mobile/README.md) : keystore.properties à côté de settings.gradle.kts, ou fichier désigné par
// -PkeystoreProperties=chemin. storeFile y est relatif au dossier du fichier. Sans clé, l'APK est signé avec la clé de debug.
val keystoreFile = providers.gradleProperty("keystoreProperties").map { rootProject.file(it) }.getOrElse(rootProject.file("keystore.properties"))
val keystoreProps = Properties().apply {
    if (keystoreFile.exists()) keystoreFile.inputStream().use { load(it) }
}

android {
    namespace = "io.github.quentinpn.openhotline"
    compileSdk = 37

    defaultConfig {
        // Appli à la marque (scripts/build-livrables.sh, BRAND_ID) : identifiant distinct, installable à côté de l'appli
        // standard. Le namespace et le package Java ne changent pas.
        applicationId = providers.gradleProperty("brandId").getOrElse("io.github.quentinpn.openhotline")
        minSdk = 29          // Android 10
        targetSdk = 35
        versionCode = 2
        versionName = "0.2.0"
    }

    signingConfigs {
        if (keystoreProps.isNotEmpty()) {
            create("company") {
                storeFile = keystoreFile.parentFile.resolve(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }

    // Marque du build (scripts/build-livrables.sh, BRAND_NAME / BRAND_ICON) : dossier de ressources et d'assets
    // (nom, icônes, page de configuration) qui remplacent ceux de src/main pour l'APK de release, sans les modifier.
    providers.gradleProperty("brandDir").orNull?.let { dir ->
        sourceSets.getByName("release") {
            res.srcDir("$dir/res")
            assets.srcDir("$dir/assets")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("company") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.core:core:1.18.0")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    implementation("androidx.webkit:webkit:1.14.0")                           // WebAuthn dans le WebView
    implementation("androidx.credentials:credentials:1.5.0")                  // passkeys : repli par CredentialManager
    implementation("androidx.credentials:credentials-play-services-auth:1.5.0")
}

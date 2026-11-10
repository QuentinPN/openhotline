import java.util.Properties

plugins {
    id("com.android.application")
}

// Clé de signature de la société (voir mobile/README.md). Sans elle, l'APK est signé avec la clé de debug.
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "io.github.quentinpn.openhotline"
    compileSdk = 37

    defaultConfig {
        applicationId = "io.github.quentinpn.openhotline"
        minSdk = 29          // Android 10
        targetSdk = 35
        versionCode = 2
        versionName = "0.2.0"
    }

    signingConfigs {
        if (keystoreProps.isNotEmpty()) {
            create("company") {
                storeFile = rootProject.file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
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

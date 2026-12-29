plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The app is the web app plus a pill, so the web files are packed in as they are.
val web = layout.buildDirectory.dir("web")
val copyWeb by tasks.registering(Sync::class) {
    from(rootDir.parentFile) {
        include("index.html", "app.css", "theme.css", "pill.html", "pill.css", "js/**", "fonts/**", "vendor/**", "icons/**")
    }
    into(web)
}

val release = rootDir.parentFile.resolve("VERSION").readText().trim()

android {
    namespace = "io.github.srakim.fala"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.srakim.fala"
        minSdk = 29
        targetSdk = 35
        versionCode = release.split(".").fold(0) { sum, part -> sum * 100 + part.toInt() }
        versionName = release
    }
    signingConfigs {
        // Set these to keep one signature across versions, so updates install in place.
        System.getenv("FALA_KEYSTORE")?.takeIf { it.isNotBlank() }?.let { store ->
            create("release") {
                storeFile = file(store)
                storePassword = System.getenv("FALA_KEYSTORE_PASSWORD")
                keyAlias = "fala"
                keyPassword = System.getenv("FALA_KEYSTORE_PASSWORD")
            }
        }
    }
    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }
    sourceSets["main"].assets.srcDir(web)
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions.jvmTarget = "17"
}

tasks.named("preBuild") { dependsOn(copyWeb) }

dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.webkit:webkit:1.13.0")
}

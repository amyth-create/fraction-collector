plugins {
    id("com.android.application")
}

android {
    namespace = "dev.secondbrain.m0"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.secondbrain.m0"
        minSdk = 31          // Android 12, plan section 7.8
        targetSdk = 36
        versionCode = 1
        versionName = "0.0-m0"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.documentfile:documentfile:1.1.0")
}

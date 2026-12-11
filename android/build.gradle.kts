allprojects {
    repositories {
        google()
        mavenCentral()
    }
}

// The stable flutter_inappwebview (Android 1.1.x) still calls
// getDefaultProguardFile('proguard-android.txt'), which AGP 9 removed. Rewrite that
// one call in the plugin's build script before Gradle evaluates it (what upstream did
// on master), so the release build keeps the stable WebView. Remove once the plugin
// is 6.2.0 or newer.
allprojects {
    if (name == "flutter_inappwebview_android") {
        val script = file("build.gradle")
        if (script.exists()) {
            val text = script.readText()
            if ("proguard-android.txt" in text) {
                script.writeText(text.replace("proguard-android.txt", "proguard-android-optimize.txt"))
            }
        }
    }
}

val newBuildDir: Directory =
    rootProject.layout.buildDirectory
        .dir("../../build")
        .get()
rootProject.layout.buildDirectory.value(newBuildDir)

subprojects {
    val newSubprojectBuildDir: Directory = newBuildDir.dir(project.name)
    project.layout.buildDirectory.value(newSubprojectBuildDir)
}
subprojects {
    project.evaluationDependsOn(":app")
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}

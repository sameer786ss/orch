const fs = require("node:fs");
const path = require("node:path");
const {
  AndroidConfig,
  withAndroidColors,
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withGradleProperties,
} = require("@expo/config-plugins");

function resolvePackageAsset(projectRoot, pkgName, relPath) {
  const pkgJsonPath = require.resolve(`${pkgName}/package.json`, {
    paths: [projectRoot, path.resolve(projectRoot, "../..")],
  });
  return path.join(path.dirname(pkgJsonPath), relPath);
}

function setGradleProperty(props, key, value) {
  const existing = props.find((item) => item.type === "property" && item.key === key);
  if (existing) {
    existing.value = value;
  } else {
    props.push({ type: "property", key, value });
  }
}

const withOrchAndroid = (config) => {
  config = withGradleProperties(config, (mod) => {
    setGradleProperty(mod.modResults, "reactNativeArchitectures", "arm64-v8a");
    setGradleProperty(mod.modResults, "android.kotlinVersion", "2.4.0");
    setGradleProperty(mod.modResults, "org.gradle.caching", "true");
    setGradleProperty(mod.modResults, "org.gradle.jvmargs", "-Xmx4096m -XX:MaxMetaspaceSize=1024m");
    setGradleProperty(mod.modResults, "android.enableMinifyInReleaseBuilds", "true");
    setGradleProperty(mod.modResults, "android.enableShrinkResourcesInReleaseBuilds", "true");
    return mod;
  });

  config = withAppBuildGradle(config, (mod) => {
    let contents = mod.modResults.contents;

    if (!contents.includes('abiFilters "arm64-v8a"')) {
      contents = contents.replace(
        "defaultConfig {",
        `defaultConfig {
        ndk {
            abiFilters "arm64-v8a"
        }`,
      );
    }

    if (!contents.includes('System.getenv("KEYSTORE_PATH")')) {
      contents = contents.replace(
        "signingConfigs {",
        `signingConfigs {
        release {
            def ksPath = System.getenv("KEYSTORE_PATH")
            if (ksPath) {
                storeFile file(ksPath)
                storePassword System.getenv("STORE_PASSWORD")
                keyAlias System.getenv("KEY_ALIAS")
                keyPassword System.getenv("KEY_PASSWORD")
            }
        }`,
      );
    }

    if (contents.includes("buildTypes {")) {
      const buildTypesIdx = contents.indexOf("buildTypes {");
      const before = contents.slice(0, buildTypesIdx);
      const after = contents.slice(buildTypesIdx).replace(
        /release\s*\{[\s\S]*?signingConfig\s+signingConfigs\.debug/,
        (match) =>
          match.replace(
            "signingConfig signingConfigs.debug",
            'signingConfig System.getenv("KEYSTORE_PATH") ? signingConfigs.release : signingConfigs.debug',
          ),
      );
      contents = before + after;
    }

    mod.modResults.contents = contents;
    return mod;
  });

  config = withAndroidColors(config, (mod) => {
    mod.modResults = AndroidConfig.Colors.assignColorValue(mod.modResults, {
      name: "orch_accent",
      value: "#FC461A",
    });
    return mod;
  });

  config = withAndroidManifest(config, (mod) => {
    mod.modResults.manifest.$["xmlns:tools"] =
      mod.modResults.manifest.$["xmlns:tools"] || "http://schemas.android.com/tools";

    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.$["android:allowBackup"] = "false";
    app.$["android:enableOnBackInvokedCallback"] = "true";

    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      app,
      "io.sentry.auto-init",
      "false",
    );
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      app,
      "com.google.firebase.messaging.default_notification_icon",
      "@drawable/notification_icon",
      "resource",
    );
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      app,
      "com.google.firebase.messaging.default_notification_color",
      "@color/orch_accent",
      "resource",
    );
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      app,
      "com.google.firebase.messaging.default_notification_channel_id",
      "orch_runs",
    );

    const replaceAttrs = new Map([
      ["com.google.firebase.messaging.default_notification_color", "android:resource"],
      ["com.google.firebase.messaging.default_notification_channel_id", "android:value"],
    ]);
    for (const item of app["meta-data"] ?? []) {
      const replaceAttr = replaceAttrs.get(item.$?.["android:name"]);
      if (replaceAttr) {
        item.$["tools:replace"] = replaceAttr;
      }
    }

    const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    mainActivity.$["android:launchMode"] = "singleTask";
    mainActivity.$["android:windowSoftInputMode"] = "adjustResize";
    return mod;
  });

  config = withDangerousMod(config, [
    "android",
    async (mod) => {
      const projectRoot = mod.modRequest.projectRoot;
      const mainDir = path.join(mod.modRequest.platformProjectRoot, "app", "src", "main");
      const androidAssetsDir = path.join(mainDir, "assets", "xterm");
      fs.mkdirSync(androidAssetsDir, { recursive: true });

      const drawableDir = path.join(mainDir, "res", "drawable-xxxhdpi");
      fs.mkdirSync(drawableDir, { recursive: true });
      fs.copyFileSync(
        path.join(projectRoot, "assets", "images", "notification-icon.png"),
        path.join(drawableDir, "notification_icon.png"),
      );

      fs.copyFileSync(
        path.join(projectRoot, "assets", "terminal.html"),
        path.join(androidAssetsDir, "terminal.html"),
      );
      fs.copyFileSync(
        resolvePackageAsset(projectRoot, "@xterm/xterm", "lib/xterm.js"),
        path.join(androidAssetsDir, "xterm.js"),
      );
      fs.copyFileSync(
        resolvePackageAsset(projectRoot, "@xterm/xterm", "css/xterm.css"),
        path.join(androidAssetsDir, "xterm.css"),
      );
      fs.copyFileSync(
        resolvePackageAsset(projectRoot, "@xterm/addon-fit", "lib/addon-fit.js"),
        path.join(androidAssetsDir, "addon-fit.js"),
      );

      return mod;
    },
  ]);

  return config;
};

module.exports = withOrchAndroid;

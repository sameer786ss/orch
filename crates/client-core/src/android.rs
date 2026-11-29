use jni::errors::ThrowRuntimeExAndDefault;
use jni::jni_mangle;
use jni::objects::JObject;
use jni::EnvUnowned;

#[jni_mangle("com.orch.app.OrchApplication")]
#[allow(non_snake_case)]
pub fn initializeTlsVerifier<'local>(mut env: EnvUnowned<'local>, application: JObject<'local>) {
    env.with_env(|env| rustls_platform_verifier::android::init_with_env(env, application))
        .resolve::<ThrowRuntimeExAndDefault>();
}

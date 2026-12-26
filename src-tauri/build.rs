fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=native/capture_bridge.m");
        cc::Build::new()
            .file("native/capture_bridge.m")
            .flag("-fobjc-arc")
            .flag("-mmacosx-version-min=14.0")
            .flag("-Wno-unused-parameter")
            .flag("-O2")
            .compile("clipdesk_capture_bridge");

        for fw in [
            "AppKit",
            "ScreenCaptureKit",
            "AVFoundation",
            "CoreImage",
            "ImageIO",
            "UniformTypeIdentifiers",
            "CoreMedia",
            "CoreGraphics",
            "CoreVideo",
            "Foundation",
        ] {
            println!("cargo:rustc-link-lib=framework={fw}");
        }
    }

    tauri_build::build()
}

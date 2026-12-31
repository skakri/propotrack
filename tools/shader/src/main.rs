//! Translate the shared propagation model to a WebGL 2 fragment shader at build time.
use naga::{ShaderStage, back::glsl, front::wgsl, valid};
use std::fs;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let source =
        fs::read_to_string("web/engine/propagation.wgsl")? + &fs::read_to_string("web/engine/fragment.wgsl")?;
    let module = wgsl::parse_str(&source).map_err(|error| error.emit_to_string(&source))?;
    let info = valid::Validator::new(valid::ValidationFlags::all(), valid::Capabilities::empty())
        .validate(&module)?;
    let options = glsl::Options {
        version: glsl::Version::new_gles(300),
        ..Default::default()
    };
    let pipeline = glsl::PipelineOptions {
        shader_stage: ShaderStage::Fragment,
        entry_point: "main".into(),
        multiview: None,
    };
    let mut output = String::new();
    let mut writer = glsl::Writer::new(
        &mut output,
        &module,
        &info,
        &options,
        &pipeline,
        Default::default(),
    )?;
    let reflection = writer.write()?;
    // Give each sampler a stable name independent of the GLSL backend.
    for (name, mapping) in reflection.texture_mapping {
        let binding = module.global_variables[mapping.texture]
            .binding
            .as_ref()
            .unwrap();
        output = output.replace(&name, &format!("grid{}", binding.binding));
    }
    fs::write("pkg/propagation.glsl", output)?;
    Ok(())
}

use super::*;

pub fn open() -> Result<Box<dyn Desktop>> {
    Err(Error::unsupported(
        "Desktop control isn't available on this system.",
    ))
}

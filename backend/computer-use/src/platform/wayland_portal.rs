use super::*;

pub fn open(_token: Option<&str>) -> Result<Box<dyn Desktop>> {
    Err(Error::unsupported(
        "Desktop control isn't available on this system.",
    ))
}

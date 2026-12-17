//! Narrow, pre-boundary mapping contract for #385/#387.
//! Nonlinear composition, locks, reflection, DSP and host limits remain #386.
//! Goal input is never a second audio processing stage.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MappingError {
    InvalidFrequency,
    InvalidHarmonicNumber,
    NumericRange,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HarmonicGoal {
    pub fundamental_hz: f64,
    pub virtual_hz: f64,
    pub interval: u32,
    pub first: i64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AffineMapping {
    slope: f64,
    offset_hz: f64,
}

fn positive(x: f64) -> bool {
    x.is_finite() && x > 0.0
}

impl AffineMapping {
    pub const IDENTITY: Self = Self { slope: 1.0, offset_hz: 0.0 };

    /// Signed raw target, not a playable/reflected output.
    /// DC policy and other physical boundaries are explicitly outside this slice.
    pub fn target_hz(self, input_hz: f64) -> Result<f64, MappingError> {
        if !positive(input_hz) {
            return Err(MappingError::InvalidFrequency);
        }
        frequency_warp_core::mapping_v2::affine_hz(input_hz,self.slope,self.offset_hz)
            .map_err(|_|MappingError::NumericRange)
    }

    pub fn slope(self) -> f64 { self.slope }
    pub fn offset_hz(self) -> f64 { self.offset_hz }
}

impl HarmonicGoal {
    /// kF -> [n+(k-1)m]V. Coefficients are the unique affine solution.
    /// An exact mathematical solution, evaluated with finite f64 precision.
    pub fn solve_affine(self) -> Result<AffineMapping, MappingError> {
        let f = self.fundamental_hz;
        let v = self.virtual_hz;
        if !positive(f) || !positive(v) {
            return Err(MappingError::InvalidFrequency);
        }
        if self.interval == 0 || !(-(u32::MAX as i64)..=u32::MAX as i64).contains(&self.first) {
            return Err(MappingError::InvalidHarmonicNumber);
        }
        let m = f64::from(self.interval);
        let step_hz = m * v;
        // The product may overflow although its quotient is finite.
        // Preserve the ordinary path; in the overflow case v > MAX/m,
        // so v/f cannot underflow for finite positive f and this m range.
        let slope = if step_hz.is_finite() { step_hz / f } else { (v / f) * m };
        let offset_hz = ((self.first as f64) - m) * v;
        // Coefficient representability is not the representability of
        // every possible target. target_hz checks the actual input;
        // a finite-band Geometry validates the actual band endpoints.
        if !positive(slope) || !offset_hz.is_finite() {
            return Err(MappingError::NumericRange);
        }
        Ok(AffineMapping { slope, offset_hz })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn goal(f: f64, v: f64, interval: u32, first: i64) -> HarmonicGoal {
        HarmonicGoal { fundamental_hz: f, virtual_hz: v, interval, first }
    }
    fn approx(actual: f64, expected: f64) {
        assert!((actual-expected).abs() <= 1e-10 * expected.abs().max(1.0),
                "{actual} != {expected}");
    }

    #[test]
    fn identity() {
        let g = goal(350., 350., 1, 1).solve_affine().unwrap();
        assert_eq!(g, AffineMapping::IDENTITY);
        for f in [0.001, 350., 700., 20000.] {
            assert_eq!(g.target_hz(f).unwrap(), f);
        }
    }

    #[test]
    fn known_examples() {
        let g = goal(350., 87.5, 4, 1).solve_affine().unwrap();
        assert_eq!(g.slope(), 1.);
        assert_eq!(g.offset_hz(), -262.5);
        assert_eq!(g.target_hz(350.).unwrap(), 87.5);
        assert_eq!(g.target_hz(1400.).unwrap(), 1137.5);
        let g = goal(350., 100., 4, 1).solve_affine().unwrap();
        approx(g.slope(), 400./350.);
        assert_eq!(g.offset_hz(), -300.);
        approx(g.target_hz(350.).unwrap(), 100.);
        approx(g.target_hz(1400.).unwrap(), 1300.);
    }

    #[test]
    fn independent_target_oracle() {
        for f in [0.001, 350., 440.25, 5000.] {
            for v in [0.001, 87.5, 100., 2010.] {
                for m in [1, 4, 12, 64] {
                    for n in [-4,0,1,3,10,64] {
                        let g = goal(f, v, m, n).solve_affine().unwrap();
                        for k in 1..=32 {
                            let number = n + i64::from((k-1)*m);
                            approx(g.target_hz(f * f64::from(k)).unwrap(),
                                   (number as f64)*v);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn signed_target_and_continuity() {
        let g = goal(350., 87.5, 4, 1).solve_affine().unwrap();
        assert_eq!(g.target_hz(100.).unwrap(), -162.5);
        assert_eq!(g.target_hz(262.5).unwrap(), 0.);
        approx(g.target_hz(262.501).unwrap()-g.target_hz(262.499).unwrap(), 0.002);
    }

    #[test]
    fn finite_affine_coefficients_do_not_require_a_finite_intermediate_step_or_unused_target() {
        let g = goal(1e308, 1e308, 2, 1).solve_affine().unwrap();
        assert_eq!(g.slope(), 2.);
        assert_eq!(g.offset_hz(), -1e308);
        // FMA evaluates the finite first target even when s*F alone
        // cannot be represented. The next large input remains rejected.
        assert_eq!(g.target_hz(1e308).unwrap(), 1e308);
        assert_eq!(g.target_hz(f64::MAX), Err(MappingError::NumericRange));
        let g = goal(1e308, 1e308, 2, 2).solve_affine().unwrap();
        assert_eq!(g.slope(), 2.);
        assert_eq!(g.offset_hz(), 0.);
        assert_eq!(g.target_hz(1e307).unwrap(), 2e307);
        assert_eq!(g.target_hz(1e308), Err(MappingError::NumericRange));
        assert_eq!(fw_v2_goal_slope(1e308, 1e308, 2, 1.), 2.);
        assert_eq!(fw_v2_goal_offset(1e308, 1e308, 2, 1.), -1e308);
        assert_eq!(fw_v2_goal_target(1e308, 1e308, 2, 1., 1e308), 1e308);
    }

    #[test]
    fn invalid_and_unrepresentable() {
        for x in [0., -1., f64::NAN, f64::INFINITY] {
            assert_eq!(goal(x, 1., 1, 1).solve_affine(), Err(MappingError::InvalidFrequency));
            assert_eq!(goal(1., x, 1, 1).solve_affine(), Err(MappingError::InvalidFrequency));
            assert_eq!(AffineMapping::IDENTITY.target_hz(x), Err(MappingError::InvalidFrequency));
        }
        assert_eq!(goal(1., 1., 0, 1).solve_affine(), Err(MappingError::InvalidHarmonicNumber));
        assert_eq!(goal(1., 1., 1, 0).solve_affine().unwrap().target_hz(1.).unwrap(),0.);
        assert_eq!(goal(1., f64::MAX, 2, 1).solve_affine(), Err(MappingError::NumericRange));
        assert_eq!(goal(f64::MAX, f64::MIN_POSITIVE, 1, 1).solve_affine(), Err(MappingError::NumericRange));
        let g = goal(1., 2., 1, 1).solve_affine().unwrap();
        assert_eq!(g.target_hz(f64::MAX), Err(MappingError::NumericRange));
    }
}

// Pure WASM boundary; NaN signifies rejected input, never an audio value.
#[no_mangle]
pub extern "C" fn fw_v2_goal_slope(f:f64,v:f64,m:u32,n:f64)->f64 {

    if !n.is_finite() || n.fract()!=0.0 || n.abs()>u32::MAX as f64 { return f64::NAN; }    (HarmonicGoal{fundamental_hz:f,virtual_hz:v,interval:m,first:n as i64})
        .solve_affine().map(|x|x.slope()).unwrap_or(f64::NAN)
}
#[no_mangle]
pub extern "C" fn fw_v2_goal_offset(f:f64,v:f64,m:u32,n:f64)->f64 {

    if !n.is_finite() || n.fract()!=0.0 || n.abs()>u32::MAX as f64 { return f64::NAN; }    (HarmonicGoal{fundamental_hz:f,virtual_hz:v,interval:m,first:n as i64})
        .solve_affine().map(|x|x.offset_hz()).unwrap_or(f64::NAN)
}
#[no_mangle]
pub extern "C" fn fw_v2_goal_target(f:f64,v:f64,m:u32,n:f64,input:f64)->f64 {

    if !n.is_finite() || n.fract()!=0.0 || n.abs()>u32::MAX as f64 { return f64::NAN; }    (HarmonicGoal{fundamental_hz:f,virtual_hz:v,interval:m,first:n as i64})
        .solve_affine().and_then(|x|x.target_hz(input)).unwrap_or(f64::NAN)
}

/// Direct affine edit. Signed raw mapping is separate from boundary/DSP policy.
#[no_mangle]
pub extern "C" fn fw_v2_affine_target(slope:f64,offset:f64,input:f64)->f64 {
    if !slope.is_finite() || !offset.is_finite() { return f64::NAN; }
    AffineMapping{slope,offset_hz:offset}.target_hz(input).unwrap_or(f64::NAN)
}
#[cfg(test)]
mod direct_tests {
    use super::*;
    #[test] fn signed_direct() {
        assert_eq!(fw_v2_affine_target(-2., 100., 75.), -50.);
        assert_eq!(fw_v2_affine_target(0., 20., 440.), 20.);
        assert!(fw_v2_affine_target(f64::NAN,0.,440.).is_nan());
        assert!(fw_v2_affine_target(1.,0.,0.).is_nan());
    }
}

/// Generalized candidate raw geometry; same Rust implementation as native.
/// Mode: 0 Fold H, 1 Blend, 2 Fold L, 3 Reciprocal. Invalid => NaN.
#[no_mangle]
pub extern "C" fn fw_v2_general_raw(f:f64,low:f64,high:f64,p:f64,a:f64,mode:u32,anchor:f64,slope:f64,q:f64,u:f64)->f64{
    prepared_geometry(low,high,p,a,mode,anchor,slope,q,u).and_then(|g|g.raw_hz(f).ok()).unwrap_or(f64::NAN)
}
/// The unshifted reference belongs to the same validated prepared geometry.
#[no_mangle]
pub extern "C" fn fw_v2_anchor_before_shift(low:f64,high:f64,p:f64,a:f64,mode:u32,anchor:f64,slope:f64,q:f64,u:f64)->f64{
    prepared_geometry(low,high,p,a,mode,anchor,slope,q,u).map(Geometry::anchor_before_shift).unwrap_or(f64::NAN)
}
/// Read the turning point of the same prepared geometry used by batch evaluation.
#[no_mangle]
pub extern "C" fn fw_v2_critical_frequency(low:f64,high:f64,p:f64,a:f64,mode:u32,anchor:f64,slope:f64,q:f64,u:f64)->f64{
    prepared_geometry(low,high,p,a,mode,anchor,slope,q,u).and_then(Geometry::critical_frequency).unwrap_or(f64::NAN)
}
/// At most eight seed values per level; the existing batch scratch
/// buffer is used, and the caller copies the result before another call.
#[no_mangle]
pub extern "C" fn fw_v2_level_boundaries(level:f64,start:f64,end:f64,low:f64,high:f64,p:f64,a:f64,mode:u32,anchor:f64,slope:f64,q:f64,u:f64)->i32{
    let Some(g)=prepared_geometry(low,high,p,a,mode,anchor,slope,q,u)else{return -1};
    let Ok(values)=g.level_boundaries(level,start,end)else{return -1};
    POINTS.with(|slot|{
        let mut buffer=slot.borrow_mut();
        if values.len()>buffer.len(){return -1}
        buffer[..values.len()].copy_from_slice(&values);
        values.len() as i32
    })
}
#[no_mangle]
pub extern "C" fn fw_v2_slope_reference(low:f64,high:f64,p:f64,a:f64,mode:u32,anchor:f64,slope:f64,q:f64,u:f64)->f64{
    prepared_geometry(low,high,p,a,mode,anchor,slope,q,u).and_then(Geometry::slope_reference).map(|(f,_)|f).unwrap_or(f64::NAN)
}
#[no_mangle]
pub extern "C" fn fw_v2_slope_for_target(f:f64,target:f64,low:f64,high:f64,p:f64,a:f64,mode:u32,anchor:f64,slope:f64,q:f64,u:f64)->f64{
    prepared_geometry(low,high,p,a,mode,anchor,slope,q,u).and_then(|g|g.slope_for_target(f,target).ok()).unwrap_or(f64::NAN)
}
#[no_mangle]
pub extern "C" fn fw_v2_signed_shift(y:f64,r:f64,q:f64,u:f64)->f64{
    frequency_warp_core::mapping_v2::signed_shift(y,r,q,u).unwrap_or(f64::NAN)
}

#[no_mangle]
pub extern "C" fn fw_v2_shift_for_target(y:f64,target:f64,r:f64,q:f64)->f64{frequency_warp_core::mapping_v2::shift_for_target(y,target,r,q).unwrap_or(f64::NAN)}

/// Graph uses the same reflection classification and gain as Stream geometry.
#[no_mangle]
pub extern "C" fn fw_v2_general_reflection(f:f64,low:f64,high:f64,p:f64,a:f64,mode:u32,anchor:f64,slope:f64,q:f64,u:f64,reflection:f64,decay:f64,kind:u32)->f64{
    prepared_geometry(low,high,p,a,mode,anchor,slope,q,u).and_then(|g|g.point(f).ok())
      .map(|point|if kind==0{point.reflection_distance()}else{point.reflection_gain(reflection,decay,anchor)}).unwrap_or(f64::NAN)
}

/// One-time migration of legacy affine processing bandwidth. This uses
/// the same native default as the former affine Stream constructor.
#[no_mangle]
pub extern "C" fn fw_v2_legacy_high(rate:f64)->f64{
    frequency_warp_core::default_frequency_high(rate)
}

#[no_mangle]
pub extern "C" fn fw_v2_affine_shift(anchor:f64,slope:f64,b:f64)->f64{
    frequency_warp_core::mapping_v2::affine_shift_coordinate(anchor,slope,b).unwrap_or(f64::NAN)
}
#[no_mangle]
pub extern "C" fn fw_v2_affine_offset(anchor:f64,slope:f64,u:f64)->f64{
    frequency_warp_core::mapping_v2::affine_offset_hz(anchor,slope,u).unwrap_or(f64::NAN)
}

use frequency_warp_core::{mapping_v2::{Geometry,Spec,Boundary,Outside,Kind},Progression};
// One entry per WASM instance/thread, keyed by the exact geometry fields.
// Undo snapshots contain only numbers, never native pointers or allocations.
std::thread_local!{
    static PREPARED: std::cell::Cell<Option<([u64;9],Geometry)>>=const{std::cell::Cell::new(None)};
    static POINTS: std::cell::RefCell<Vec<f64>>=const{std::cell::RefCell::new(Vec::new())};
}
fn prepared_geometry(low:f64,high:f64,p:f64,a:f64,mode:u32,anchor:f64,slope:f64,q:f64,u:f64)->Option<Geometry>{
    let key=[low.to_bits(),high.to_bits(),p.to_bits(),a.to_bits(),u64::from(mode),anchor.to_bits(),slope.to_bits(),q.to_bits(),u.to_bits()];
    PREPARED.with(|slot|{
        if let Some((prior,g))=slot.get(){if prior==key{return Some(g)}}
        let mode=match mode{0=>Progression::FoldHigh,1=>Progression::Blend,2=>Progression::FoldLow,3=>Progression::Reciprocal,_=>return None};
        let g=Geometry::new(Spec{low,high,curvature:p,invert:a,mode,anchor,slope,shift_curvature:q,shift:u}).ok()?;
        slot.set(Some((key,g)));Some(g)
    })
}
// Row: input Hz, signed raw (NaN outside theoretical band), reflection
// distance, theoretical gain, physical output Hz (NaN if absent/unknown),
// classification, physical gain. No physical output is claimed at rate=0.
const POINT_STRIDE:usize=7;
#[no_mangle]
pub extern "C" fn fw_v2_batch_buffer(count:u32)->*mut f64{
    let Some(needed)=(count as usize).checked_mul(POINT_STRIDE) else{return std::ptr::null_mut()};
    if needed==0{return std::ptr::null_mut()}
    POINTS.with(|slot|{
        let mut v=slot.borrow_mut();
        if needed>v.len(){
            let additional=needed-v.len();
            if v.try_reserve(additional).is_err(){return std::ptr::null_mut()}
            v.resize(needed,0.0);
        }
        v.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn fw_v2_batch_evaluate(count:u32,low:f64,high:f64,p:f64,a:f64,mode:u32,anchor:f64,slope:f64,q:f64,u:f64,outside:u32,reflection:f64,decay:f64,rate:f64)->i32{
    if ![0,1].contains(&outside)||!(0.0..=1.0).contains(&reflection)||!(0.0..=1.0).contains(&decay)||!rate.is_finite()||rate<0.0{return -1}
    let Some(g)=prepared_geometry(low,high,p,a,mode,anchor,slope,q,u)else{return -1};
    let Some(needed)=(count as usize).checked_mul(POINT_STRIDE)else{return -1};
    let boundary=Boundary{sample_rate:rate,outside:if outside==1{Outside::Pass}else{Outside::Kill},reflection,decay};
    POINTS.with(|slot|{
        let mut buffer=slot.borrow_mut();
        if needed>buffer.len(){return -1}
        for row in buffer[..needed].chunks_exact_mut(POINT_STRIDE){
            let f=row[0];
            row[1..].fill(f64::NAN);row[5]=7.0;
            if !f.is_finite()||f<0.0{continue}
            let in_band=f>=low&&f<=high;
            let actual=rate>0.0&&f<=rate*0.5;
            let resolved=if actual{match g.resolve(f,boundary){Ok(v)=>Some(v),Err(_)=>continue}}else{None};
            let raw=if let Some(v)=resolved{v.raw}else if in_band{match g.point(f){Ok(v)=>Some(v),Err(_)=>continue}}else{None};
            let gain=if let Some(point)=raw{
                row[1]=point.signed_hz;row[2]=point.reflection_distance();
                point.reflection_gain(reflection,decay,anchor)
            }else{row[2]=0.0;if outside==1{1.0}else{0.0}};
            row[3]=gain;
            if let Some(v)=resolved{
                row[4]=v.output_hz.unwrap_or(f64::NAN);row[6]=v.gain;
                row[5]=match v.kind{Kind::OutsidePass=>0.0,Kind::OutsideKill=>1.0,Kind::Mapped=>2.0,Kind::Dc=>3.0,Kind::NyquistRejected=>4.0,Kind::ReflectionSuppressed=>5.0};
            }else if rate>0.0{row[5]=6.0;row[6]=0.0;}
            else{
                row[5]=if !in_band{if outside==1{0.0}else{1.0}}else if gain==0.0{5.0}else if row[1]==0.0{3.0}else{2.0};
            }
        }
        0
    })
}

#[no_mangle]
pub extern "C" fn fw_v2_invert_reference(low:f64,high:f64,p:f64,a:f64,mode:u32)->f64{
    frequency_warp_core::warp_invert_reference_frequency(low,high,p,a,mode)
}

#[cfg(test)]
mod prepared_reference_tests {
 use super::*;
 #[test] fn reference_lookup_keeps_the_actual_geometry_prepared(){
  let (l,h,p,a,mode,anchor,s,q,u)=(100.,1000.,0.5,0.4,3,350.,0.8,0.5,0.125);
  let actual=fw_v2_general_raw(anchor,l,h,p,a,mode,anchor,s,q,u);
  let before=PREPARED.with(|slot|slot.get().unwrap().0);
  let j=fw_v2_anchor_before_shift(l,h,p,a,mode,anchor,s,q,u);
  assert!(j.is_finite()&&actual.is_finite());
  assert_eq!(PREPARED.with(|slot|slot.get().unwrap().0),before);
  assert!((fw_v2_signed_shift(j,anchor,q,u)-actual).abs()<1e-9);
  assert!(fw_v2_anchor_before_shift(h,l,p,a,mode,anchor,s,q,u).is_nan());
 }
}

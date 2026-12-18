//! Candidate v2 geometry (#397 / #386 D1): one native/WASM mathematical
//! owner, no second audio processor. Legacy mapping and DSP entrypoints are
//! unchanged. Raw signed targets are not claims of realizable audio.
use super::{inversion_critical_frequency,map_frequency,reflection,Progression,Settings};

#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub enum Error { Domain, NumericRange, Boundary }
fn finite(x:f64)->Result<f64,Error>{if x.is_finite(){Ok(x)}else{Err(Error::NumericRange)}}
fn positive(x:f64)->bool{x.is_finite()&&x>0.0}
fn exp_signed(log:f64,sign:f64)->Result<f64,Error>{finite(sign*log.exp())}

/// Shared signed affine primitive. The input is a positive source Hz.
pub fn affine_hz(f:f64,slope:f64,offset:f64)->Result<f64,Error>{
    if !positive(f)||!slope.is_finite()||!offset.is_finite(){return Err(Error::Domain)}
    finite(slope.mul_add(f,offset))
}

/// Translate on a signed power coordinate. r>0, 0<=q<=1, finite u.
/// q=1 is additive Hz; q=0 is the two-sided log limit. At q>0,
/// negative intermediate values continue through the same transform.
/// Floating-point underflow may round to signed zero; overflow is rejected.
pub fn signed_shift(y:f64,r:f64,q:f64,u:f64)->Result<f64,Error>{
    if !y.is_finite()||!positive(r)||!(0.0..=1.0).contains(&q)||!u.is_finite(){return Err(Error::Domain)}
    if u==0.0{return Ok(y)}
    if q==1.0{return finite(r.mul_add(u,y))}
    if q==0.0{
        if y==0.0{return Ok(0.0)}
        return exp_signed(y.abs().ln()+y.signum()*u,y.signum());
    }
    if y==0.0{
        return exp_signed(r.ln()+(q.ln()+u.abs().ln())/q,u.signum());
    }
    let log_y=y.abs().ln();
    let sign=y.signum()*u.signum();
    // Relative to |y/r|^q, the normalized additive increment is
    // delta=sign(y)*q*u*exp(-q*ln(|y|/r)). Work in logs to avoid overflow
    // in ratios. For tiny q use log1p(delta)/delta, not 1+delta rounded
    // to 1; for a crossing use expm1 to avoid cancellation near -1.
    let log_t=u.abs().ln()-q*(log_y-r.ln());
    let log_delta=q.ln()+log_t;
    let (factor_sign, correction)=if log_delta < (0.5_f64).ln(){
        let delta=sign*log_delta.exp();
        let t=sign*log_t.exp();
        let ratio=if delta==0.0{1.0}else{delta.ln_1p()/delta};
        (1.0,t*ratio)
    }else if sign>0.0{
        let log_factor=if log_delta>0.0{log_delta+(-log_delta).exp().ln_1p()}else{log_delta.exp().ln_1p()};
        (1.0,log_factor/q)
    }else if log_delta>0.0{
        // abs(1-exp(log_delta)); stable also when exp(log_delta)
        // cannot be represented directly.
        let log_factor=if log_delta>1.0{log_delta+(-(-log_delta).exp()).ln_1p()}else{log_delta.exp_m1().ln()};
        (-1.0,log_factor/q)
    }else if log_delta==0.0{
        return Ok(0.0);
    }else{
        (1.0,(-log_delta.exp_m1()).ln()/q)
    };
    // Keep the original magnitude when applying a small log displacement;
    // exp(ln(y)+correction) alone loses adjacent-float precision.
    finite(y.signum()*factor_sign*super::scale_log(y.abs(),correction))
}

/// Coordinate displacement that maps a signed intermediate y to target.
/// At the logarithmic limit the sign cannot change. Reject impossible
/// targets instead of pretending an unrestricted graph handle.
pub fn shift_for_target(y:f64,target:f64,r:f64,q:f64)->Result<f64,Error>{
    if !y.is_finite()||!target.is_finite()||!positive(r)||!(0.0..=1.0).contains(&q){return Err(Error::Domain)}
    if y==target{return Ok(0.0)}
    if q==1.0{return finite((target-y)/r)}
    if q==0.0{
        if y==0.0||target==0.0||y.signum()!=target.signum(){return Err(Error::Domain)}
        return finite(y.signum()*(target.abs().ln()-y.abs().ln()));
    }
    let power=|x:f64|if x==0.0{0.0}else{x.signum()*(q*(x.abs().ln()-r.ln())).exp()};
    if y!=0.0&&target!=0.0&&y.signum()==target.signum(){
        return finite(power(y)*(q*(target.abs().ln()-y.abs().ln())).exp_m1()/q)
    }
    finite((power(target)-power(y))/q)
}

#[derive(Clone,Copy,Debug)]
pub struct Spec {
    pub low:f64,pub high:f64,pub curvature:f64,pub invert:f64,pub mode:Progression,
    pub anchor:f64,pub slope:f64,pub shift_curvature:f64,pub shift:f64,
}
/// Affine specialization of the one geometry. Keep the two conversions
/// together so the editor, migration and streaming DSP use the same value.
pub fn affine_shift_coordinate(anchor:f64,slope:f64,offset_hz:f64)->Result<f64,Error>{
    if !positive(anchor)||!slope.is_finite()||!offset_hz.is_finite(){return Err(Error::Domain)}
    // Preserve the exact zero intercept without a multiply/divide round trip.
    if offset_hz==0.0{return finite(slope-1.0)}
    let direct=(offset_hz-(1.0-slope)*anchor)/anchor;
    finite(if direct.is_finite(){direct}else{offset_hz/anchor-(1.0-slope)})
}
pub fn affine_offset_hz(anchor:f64,slope:f64,shift:f64)->Result<f64,Error>{
    if !positive(anchor)||!slope.is_finite()||!shift.is_finite(){return Err(Error::Domain)}
    finite(((1.0-slope)+shift)*anchor)
}
impl Spec{
    /// In the initial affine specialization, derive u from b rather than
    /// store b and an independently editable output pivot. Anchor is the
    /// physical input reference; its transformed value is derived.
    pub fn affine(low:f64,high:f64,anchor:f64,slope:f64,offset_hz:f64)->Result<Self,Error>{
        if !positive(anchor)||!slope.is_finite()||!offset_hz.is_finite(){return Err(Error::Domain)}
        let shift=affine_shift_coordinate(anchor,slope,offset_hz)?;
        let spec=Self{low,high,curvature:1.0,invert:0.0,mode:Progression::Reciprocal,anchor,slope,shift_curvature:1.0,shift};
        Geometry::new(spec)?;
        Ok(spec)
    }
    fn settings(self)->Settings{Settings{low:self.low,high:self.high,curvature:self.curvature,invert:self.invert,mode:self.mode,quality:0}}
}
#[derive(Clone,Copy,Debug)]
pub struct Geometry{
    spec:Spec,
    anchor_mapped:f64,
    critical:Option<(f64,f64)>,
}
#[derive(Clone,Copy,Debug,PartialEq)]
pub struct RawPoint{pub signed_hz:f64,pub fold_distance_hz:f64,pub negative_distance_hz:f64}
impl RawPoint{
    pub fn reflection_distance(self)->f64{self.fold_distance_hz+self.negative_distance_hz}
    pub fn reflection_gain(self,synthesis:f64,decay:f64,anchor:f64)->f64{
        reflection::gain(self.reflection_distance(),synthesis,decay,anchor)
    }
}
impl Geometry{
    pub fn new(spec:Spec)->Result<Self,Error>{
        if !spec.slope.is_finite()||!(0.0..=1.0).contains(&spec.shift_curvature)||!spec.shift.is_finite(){return Err(Error::Domain)}
        let settings=spec.settings();
        // The finite inversion interval is not a restriction on the
        // independent stretch/shift reference. Continue the boundary's
        // displacement beyond each edge, continuously, in Hz. Only the
        // reference is evaluated outside the band; resolve still owns
        // actual outside pass/kill.
        if !positive(spec.anchor){return Err(Error::Domain)}
        map_frequency(spec.low,settings).map_err(|_|Error::Domain)?;
        let edge=spec.anchor.clamp(spec.low,spec.high);
        let mapped=map_frequency(edge,settings).map_err(|_|Error::Domain)?;
        let anchor_mapped=finite(if spec.invert==0.0{spec.anchor}
            else if spec.anchor<edge{spec.anchor+(mapped-edge)}
            else{mapped+(spec.anchor-edge)})?;
        if !positive(anchor_mapped){return Err(Error::NumericRange)}
        let mut result=Self{spec,anchor_mapped,critical:None};
        // Stretch and signed shift are monotone (possibly reversed by
        // slope), so the inversion stage determines the turning points.
        // Validate the actual interior extremum as well as the endpoints.
        if let Some(f)=inversion_critical_frequency(settings){result.critical=Some((f,result.raw_hz(f)?));}
        result.raw_hz(spec.low)?;result.raw_hz(spec.high)?;
        Ok(result)
    }
    pub fn spec(self)->Spec{self.spec}
    /// I(A), before the signed shift. Stretch leaves this reference fixed.
    /// Read the already prepared value; no hypothetical zero-shift geometry.
    pub fn anchor_before_shift(self)->f64{self.anchor_mapped}
    /// Prepared monotonic-interval boundary; no second inversion formula.
    pub fn critical_frequency(self)->Option<f64>{self.critical.map(|(f,_)|f)}
    /// Bracket crossings of a raw output level on each prepared monotone
    /// interval. Return adjacent representable positive inputs on opposite
    /// sides of < and <= separately, so a rounded equality plateau has
    /// both boundaries. No assumption of a representable exact real root.
    pub fn level_boundaries(self,level:f64,start:f64,end:f64)->Result<Vec<f64>,Error>{
        if !level.is_finite()||!positive(start)||!positive(end)||start<self.spec.low||end>self.spec.high||start>end{return Err(Error::Domain)}
        let mut cuts=vec![start];
        if let Some(f)=self.critical_frequency(){if f>start&&f<end{cuts.push(f)}}
        cuts.push(end);
        let mut result=Vec::with_capacity(8);
        for pair in cuts.windows(2){
            let (a,b)=(pair[0],pair[1]);
            let (ya,yb)=(self.raw_hz(a)?,self.raw_hz(b)?);
            for inclusive in [false,true]{
                let side=|y:f64|if inclusive{y<=level}else{y<level};
                let left=side(ya);
                if left==side(yb){continue}
                // Positive finite f64 bit patterns are ordered by value.
                // Binary search across exponent boundaries as well as
                // mantissas, without cancellation in a Hz midpoint.
                let (mut lo,mut hi)=(a.to_bits(),b.to_bits());
                while hi-lo>1{
                    let mid=lo+(hi-lo)/2;
                    if side(self.raw_hz(f64::from_bits(mid))?)==left{lo=mid}else{hi=mid}
                }
                result.extend([f64::from_bits(lo),f64::from_bits(hi)]);
            }
        }
        result.sort_by(f64::total_cmp);
        result.dedup();
        Ok(result)
    }
    pub fn is_identity(self)->bool{self.spec.invert==0.0&&self.spec.slope==1.0&&self.spec.shift==0.0}
    fn inverted_hz(self,f:f64)->Result<f64,Error>{
        if f==self.spec.anchor{Ok(self.anchor_mapped)}
        else{finite(map_frequency(f,self.spec.settings()).map_err(|_|Error::Domain)?)}
    }
    /// The largest actual inversion displacement from J, among the
    /// specified band endpoints and Fold hinge. No invented denominator.
    pub fn slope_reference(self)->Option<(f64,f64)>{
        let mut best=None;
        let hinge=if matches!(self.spec.mode,Progression::FoldHigh|Progression::FoldLow){self.critical_frequency()}else{None};
        for f in [Some(self.spec.low),Some(self.spec.high),hinge].into_iter().flatten(){
            let delta=self.inverted_hz(f).ok()?-self.anchor_mapped;
            if delta.is_finite()&&delta!=0.0&&best.map_or(true,|(_,d): (f64,f64)|delta.abs()>d.abs()){best=Some((f,delta))}
        }
        best
    }
    pub fn slope_for_target(self,f:f64,target:f64)->Result<f64,Error>{
        if !target.is_finite(){return Err(Error::Domain)}
        let delta=self.inverted_hz(f)?-self.anchor_mapped;
        if delta==0.0||!delta.is_finite(){return Err(Error::Domain)}
        if target==self.raw_hz(f)?{return Ok(self.spec.slope)}
        let y=signed_shift(target,self.spec.anchor,self.spec.shift_curvature,-self.spec.shift)?;
        finite((y-self.anchor_mapped)/delta)
    }
    pub fn raw_hz(self,f:f64)->Result<f64,Error>{
        let mapped=self.inverted_hz(f)?;
        // In the affine specialization, combine the constant terms before
        // evaluating f. Otherwise tiny slopes can be rounded to zero by
        // cancellation around the anchor, even for a zero affine offset.
        if self.spec.invert==0.0&&(self.spec.shift_curvature==1.0||self.spec.shift==0.0){
            return affine_hz(mapped,self.spec.slope,affine_offset_hz(self.spec.anchor,self.spec.slope,self.spec.shift)?)
        }
        let y=if self.spec.slope==1.0{mapped}else{finite(self.spec.slope.mul_add(mapped-self.anchor_mapped,self.anchor_mapped))?};
        signed_shift(y,self.spec.anchor,self.spec.shift_curvature,self.spec.shift)
    }
    pub fn point(self,f:f64)->Result<RawPoint,Error>{
        let signed_hz=self.raw_hz(f)?;
        let fold_distance_hz=match self.critical{
            Some((hinge,target)) if matches!(self.spec.mode,Progression::FoldHigh)&&f>hinge||matches!(self.spec.mode,Progression::FoldLow)&&f<hinge=>finite((signed_hz-target).abs())?,
            _=>0.0
        };
        Ok(RawPoint{signed_hz,fold_distance_hz,negative_distance_hz:(-signed_hz).max(0.0)})
    }
    pub fn resolve(self,f:f64,b:Boundary)->Result<Resolved,Error>{
        if !positive(b.sample_rate)||!(0.0..=1.0).contains(&b.reflection)||!(0.0..=1.0).contains(&b.decay)||
           !f.is_finite()||f<0.0||f>b.sample_rate*0.5{return Err(Error::Boundary)}
        if f<self.spec.low||f>self.spec.high{
            return Ok(match b.outside{
                Outside::Pass=>Resolved{raw:None,output_hz:Some(f),gain:1.0,kind:Kind::OutsidePass},
                Outside::Kill=>Resolved{raw:None,output_hz:None,gain:0.0,kind:Kind::OutsideKill}
            });
        }
        let raw=self.point(f)?;
        let hz=raw.signed_hz.abs();
        let gain=finite(raw.reflection_gain(b.reflection,b.decay,self.spec.anchor))?;
        let (kind,output_hz,gain)=if hz>=b.sample_rate*0.5{(Kind::NyquistRejected,None,0.0)}
            else if gain==0.0{(Kind::ReflectionSuppressed,None,0.0)}
            else if hz==0.0{(Kind::Dc,Some(0.0),gain)}
            else{(Kind::Mapped,Some(hz),gain)};
        Ok(Resolved{raw:Some(raw),output_hz,gain,kind})
    }
}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub enum Outside{Pass,Kill}
#[derive(Clone,Copy,Debug)]
pub struct Boundary{pub sample_rate:f64,pub outside:Outside,pub reflection:f64,pub decay:f64}
/// DC is an explicit mathematical result, not a claimed audio oscillator.
/// Nyquist rejection is not aliasing; Crusher is a separate operation.
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub enum Kind{OutsidePass,OutsideKill,Mapped,Dc,NyquistRejected,ReflectionSuppressed}
#[derive(Clone,Copy,Debug,PartialEq)]
pub struct Resolved{pub raw:Option<RawPoint>,pub output_hz:Option<f64>,pub gain:f64,pub kind:Kind}

#[cfg(test)]
mod tests{
 use super::*;
 fn approx(a:f64,b:f64){assert!((a-b).abs()<=1e-9*b.abs().max(1.0),"{a} != {b}")}
 fn spec()->Spec{Spec{low:0.001,high:20000.,curvature:0.5,invert:0.,mode:Progression::Reciprocal,anchor:350.,slope:1.,shift_curvature:0.5,shift:0.}}
 fn boundary()->Boundary{Boundary{sample_rate:48000.,outside:Outside::Pass,reflection:1.,decay:0.}}
 #[test]fn nonfold_extrema_are_validated_before_a_geometry_can_be_used(){
  for (mode,p,center) in [(Progression::Reciprocal,1.,50.5),(Progression::Blend,0.,10.)]{
   let s=Spec{low:1.,high:100.,anchor:1.,curvature:p,invert:0.5,mode,slope:1e307,shift_curvature:1.,shift:0.};
   assert!(matches!(Geometry::new(s),Err(Error::NumericRange)),"{mode:?}");
   let valid=Geometry::new(Spec{slope:1e305,..s}).unwrap();
   assert!(valid.raw_hz(1.).unwrap().is_finite());
   assert!(valid.raw_hz(100.).unwrap().is_finite());
   assert!(valid.raw_hz(center).unwrap().is_finite());
   assert_eq!(valid.point(center).unwrap().fold_distance_hz,0.);
  }
 }
 #[test]fn level_boundaries_bracket_both_sides_and_both_monotone_intervals(){
  let g=Geometry::new(Spec::affine(100.,1000.,350.,1.,-350.).unwrap()).unwrap();
  let roots=g.level_boundaries(0.,100.,1000.).unwrap();
  assert!(roots.contains(&350.));
  assert_eq!(roots.len(),3);
  assert!(g.raw_hz(roots[0]).unwrap()<0.&&g.raw_hz(roots[2]).unwrap()>0.);
  assert_eq!(roots[1].to_bits()-roots[0].to_bits(),1);
  assert_eq!(roots[2].to_bits()-roots[1].to_bits(),1);
  assert!(g.level_boundaries(0.,500.,1000.).unwrap().is_empty());
  assert!(g.level_boundaries(0.,10.,1000.).is_err());
  let constant=Geometry::new(Spec::affine(100.,1000.,350.,0.,0.).unwrap()).unwrap();
  assert!(constant.level_boundaries(0.,100.,1000.).unwrap().is_empty());
  let curved=Geometry::new(Spec{low:1.,high:100.,anchor:1.,curvature:1.,invert:0.5,mode:Progression::Reciprocal,slope:1.,shift_curvature:1.,shift:0.}).unwrap();
  let roots=curved.level_boundaries(30.,1.,100.).unwrap();
  for expected in [(101.-6601_f64.sqrt())/2.,(101.+6601_f64.sqrt())/2.]{
   assert!(roots.iter().any(|f|(f-expected).abs()<1e-10));
  }
  // A rounded equality plateau may span several input floats. Each
  // of the two crossings can therefore require four distinct endpoints.
  assert!((4..=8).contains(&roots.len()),"{roots:?}");
  for expected in [(101.-6601_f64.sqrt())/2.,(101.+6601_f64.sqrt())/2.]{
   for inclusive in [false,true]{
    let side=|y:f64|if inclusive{y<=30.}else{y<30.};
    assert!(roots.windows(2).any(|w|(w[0]-expected).abs()<1e-10&&
     w[1].to_bits()-w[0].to_bits()==1&&side(curved.raw_hz(w[0]).unwrap())!=side(curved.raw_hz(w[1]).unwrap())), "{expected} {inclusive} {roots:?}");
   }
  }
 }
 #[test]fn slope_handle_uses_inversion_reference_and_inverse_shift(){
  for mode in [Progression::FoldHigh,Progression::Blend,Progression::FoldLow,Progression::Reciprocal]{
   for q in [0.,0.5,1.]{
    let s=Spec{low:100.,high:1000.,anchor:1200.,curvature:0.5,invert:0.4,mode,slope:0.5,shift_curvature:q,shift:0.125};
    let g=Geometry::new(s).unwrap();
    let (f,d)=g.slope_reference().unwrap();
    let h=Geometry::new(Spec{slope:0.75,..s}).unwrap();
    assert!(d.abs()>0.);
    approx(g.slope_for_target(f,h.raw_hz(f).unwrap()).unwrap(),0.75);
    assert_eq!(g.slope_for_target(f,g.raw_hz(f).unwrap()).unwrap(),s.slope);
   }
  }
  let s=Spec{low:100.,high:1000.,anchor:550.,curvature:1.,invert:0.5,mode:Progression::Blend,slope:1.,shift_curvature:1.,shift:0.};
  let g=Geometry::new(s).unwrap();
  assert!(g.slope_reference().is_none());
  assert!(g.slope_for_target(100.,200.).is_err());
 }
 #[test]fn signed_shift_independent_coordinate_oracle(){
  for y in [-1000.0_f64,-25.,-0.001,0.,0.001,25.,1000.]{
   for q in [0.125,0.5,0.75,1.]{
    for u in [-2.,-0.3,0.,0.7,2.]{
     let r=100.;
     let z=y.signum()*(y/r).abs().powf(q)+q*u;
     let expected=z.signum()*r*z.abs().powf(1./q);
     approx(signed_shift(y,r,q,u).unwrap(),expected);
    }
   }
  }
  approx(signed_shift(-25.,100.,0.5,1.).unwrap(),0.);
  approx(signed_shift(-25.,100.,0.5,2.).unwrap(),25.);
  assert_eq!(signed_shift(-25.,100.,1.,0.25).unwrap(),0.);
 }
 #[test]fn logarithmic_limit_and_composition(){
  for y in [-1000.0_f64,-25.,-0.001,0.,0.001,25.,1000.]{
   for u in [-2.,0.,2.]{
    let expected=if y==0.{0.}else{y*(y.signum()*u).exp()};
    approx(signed_shift(y,100.,0.,u).unwrap(),expected);
    let close=signed_shift(y,100.,1e-12,u).unwrap();
    assert!((close-expected).abs()<1e-8*expected.abs().max(1.));
    for q in [0.,0.01,0.5,1.]{
     let z=signed_shift(signed_shift(y,100.,q,u).unwrap(),100.,q,0.75).unwrap();
     approx(z,signed_shift(y,100.,q,u+0.75).unwrap());
    }
   }
  }
 }
 #[test]fn affine_oracle_and_exact_identity(){
  for (f,v,m,n) in [(350.,87.5,4.,1.),(350.,100.,4.,1.),(440.,220.,1.,3.)]{
   let s=m*v/f;let b=(n-m)*v;let g=Geometry::new(Spec::affine(0.001,20000.,350.,s,b).unwrap()).unwrap();
   for k in 1..=32{let x=f*k as f64;approx(g.raw_hz(x).unwrap(),(n+(k-1) as f64*m)*v);approx(g.raw_hz(x).unwrap(),affine_hz(x,s,b).unwrap());}
  }
  for p in [0.,0.5,1.]{for q in [0.,0.5,1.]{let g=Geometry::new(Spec{curvature:p,shift_curvature:q,..spec()}).unwrap();assert!(g.is_identity());for f in [0.001,350.,20000.]{assert_eq!(g.raw_hz(f).unwrap(),f);}}}
 }
 #[test]fn prepared_reference_is_independent_of_shift_and_slope(){
  for mode in [Progression::FoldHigh,Progression::FoldLow,Progression::Blend,Progression::Reciprocal]{
   for anchor in [350.,1200.]{
    for q in [0.,0.5,1.]{
     let s=Spec{low:100.,high:1000.,anchor,curvature:0.5,invert:0.4,mode,slope:0.8,shift_curvature:q,shift:0.125};
     let g=Geometry::new(s).unwrap();
     let zero=Geometry::new(Spec{shift:0.,..s}).unwrap();
     approx(g.anchor_before_shift(),zero.raw_hz(anchor).unwrap());
     approx(g.raw_hz(anchor).unwrap(),signed_shift(g.anchor_before_shift(),anchor,q,s.shift).unwrap());
    }
   }
  }
  // The reference is defined by inversion, not by a cancellation-prone
  // affine offset at a large slope.
  let g=Geometry::new(Spec{anchor:350.,slope:1e16,shift_curvature:1.,shift:0.,..spec()}).unwrap();
  assert_eq!(g.anchor_before_shift(),350.);
 }
 #[test]fn inversion_and_independent_shift_curvature(){
  for p in [0.,0.5,1.]{
   let s=Spec{low:100.,high:1000.,anchor:350.,invert:1.,curvature:p,shift_curvature:1.,shift:0.,..spec()};
   let g=Geometry::new(s).unwrap();
   approx(g.raw_hz(100.).unwrap(),1000.);approx(g.raw_hz(1000.).unwrap(),100.);
   let h=Geometry::new(Spec{shift:0.2,..s}).unwrap();
   approx(h.raw_hz(400.).unwrap(),g.raw_hz(400.).unwrap()+70.);
   let k=Geometry::new(Spec{shift:0.2,shift_curvature:0.,..s}).unwrap();
   approx(k.raw_hz(400.).unwrap(),g.raw_hz(400.).unwrap()*0.2_f64.exp());
   let anchor=map_frequency(s.anchor,s.settings()).unwrap();
   for slope in [-2.,0.,2.]{approx(Geometry::new(Spec{slope,..s}).unwrap().raw_hz(s.anchor).unwrap(),anchor);}
  }
 }
 #[test]fn signed_stage_is_not_skipped_and_boundaries_are_distinct(){
  let g=Geometry::new(Spec{low:100.,high:1000.,anchor:350.,slope:-1.,shift_curvature:0.5,shift:2.,..spec()}).unwrap();
  // I=identity, stretched y=700-900=-200; a curved translation crosses zero.
  approx(g.raw_hz(900.).unwrap(),signed_shift(-200.,350.,0.5,2.).unwrap());
  assert!(g.raw_hz(900.).unwrap()>0.);
  let inverse=Geometry::new(Spec{low:100.,high:1000.,anchor:350.,slope:-1.,shift:0.,..spec()}).unwrap();
  assert_eq!(inverse.point(400.).unwrap().fold_distance_hz,0.);
  assert_eq!(inverse.point(900.).unwrap().negative_distance_hz,200.);
  let g=Geometry::new(Spec::affine(100.,1000.,350.,1.,-350.).unwrap()).unwrap();
  let b=boundary();
  assert_eq!(g.resolve(10.,b).unwrap().kind,Kind::OutsidePass);
  assert_eq!(g.resolve(10.,Boundary{outside:Outside::Kill,..b}).unwrap().kind,Kind::OutsideKill);
  assert_eq!(g.resolve(350.,b).unwrap().kind,Kind::Dc);
  let n=g.resolve(200.,b).unwrap();assert_eq!(n.output_hz,Some(150.));assert_eq!(n.raw.unwrap().signed_hz,-150.);
  assert_eq!(g.resolve(200.,Boundary{reflection:0.,..b}).unwrap().kind,Kind::ReflectionSuppressed);
  let high=Geometry::new(Spec::affine(100.,1000.,350.,1.,30000.).unwrap()).unwrap();
  assert_eq!(high.resolve(500.,b).unwrap().kind,Kind::NyquistRejected);
 }
 #[test]fn only_actual_fold_travel_attenuates(){
  for mode in [Progression::FoldHigh,Progression::FoldLow]{
   let g=Geometry::new(Spec{low:100.,high:1000.,anchor:350.,curvature:1.,invert:0.5,mode,shift:0.,..spec()}).unwrap();
   let (forward,reflected)=if matches!(mode,Progression::FoldHigh){(200.,900.)}else{(900.,200.)};
   assert_eq!(g.point(forward).unwrap().fold_distance_hz,0.);
   assert!(g.point(reflected).unwrap().fold_distance_hz>0.);
   assert_eq!(g.resolve(forward,Boundary{reflection:0.,..boundary()}).unwrap().gain,1.);
   assert_eq!(g.resolve(reflected,Boundary{reflection:0.,..boundary()}).unwrap().kind,Kind::ReflectionSuppressed);
  }
 }
 #[test]fn invalid_and_extreme_numeric_behavior(){
  assert!(signed_shift(1.,0.,0.5,1.).is_err());
  assert!(signed_shift(1.,1.,-0.1,1.).is_err());
  assert_eq!(signed_shift(1.,1.,0.,10000.),Err(Error::NumericRange));
  assert_eq!(signed_shift(0.,1.,1e-12,0.1).unwrap(),0.);
  let extreme=signed_shift(1e-200,1e200,0.5,2.).unwrap();
  approx(extreme/1e200,1.);
  assert!(Geometry::new(Spec{anchor:1e8,..spec()}).is_ok());
  assert!(Geometry::new(spec()).unwrap().resolve(48001.,boundary()).is_err());
 }
}

#[cfg(test)]
mod independent_band_tests {
 use super::*;
 #[test] fn independent_reference_and_theoretical_band(){
  let b=Boundary{sample_rate:8192.,outside:Outside::Pass,reflection:1.,decay:0.};
  for anchor in [20.,350.,12000.] {
   let g=Geometry::new(Spec::affine(100.,30000.,anchor,1.,128.).unwrap()).unwrap();
   assert!((g.raw_hz(anchor).unwrap()-anchor-128.).abs()<1e-8);
   assert!((g.resolve(512.,b).unwrap().output_hz.unwrap()-640.).abs()<1e-8);
   assert_eq!(g.resolve(20.,b).unwrap().kind,Kind::OutsidePass);
  }
  let g=Geometry::new(Spec{low:100.,high:1000.,anchor:1200.,curvature:1.,invert:1.,mode:Progression::Blend,slope:2.,shift_curvature:1.,shift:0.}).unwrap();
  // I(H)=L; outside reference continues the displacement, not the audio.
  assert!((g.raw_hz(1200.).unwrap()-300.).abs()<1e-8);
  assert!((g.raw_hz(500.).unwrap()-900.).abs()<1e-8);
  let tiny=Geometry::new(Spec::affine(100.,30000.,1e-100,1.,0.).unwrap()).unwrap();
  assert_eq!(tiny.raw_hz(1e-100).unwrap(),1e-100);
  assert_eq!(tiny.raw_hz(512.).unwrap(),512.);
  let empty=Geometry::new(Spec::affine(5000.,8000.,300.,1.,0.).unwrap()).unwrap();
  assert_eq!(empty.resolve(512.,b).unwrap().kind,Kind::OutsidePass);
  assert_eq!(empty.resolve(512.,Boundary{outside:Outside::Kill,..b}).unwrap().kind,Kind::OutsideKill);
 }
}

#[cfg(test)]
mod affine_precision_tests{
 use super::*;
 #[test]fn tiny_slope_keeps_nonzero_target(){
  let slope=1e-20;let spec=Spec::affine(0.001,16000.,350.,slope,0.).unwrap();
  let g=Geometry::new(spec).unwrap();
  assert_eq!(affine_offset_hz(spec.anchor,spec.slope,spec.shift).unwrap(),0.);
  assert_eq!(g.raw_hz(350.).unwrap(),350.*slope);
  assert_eq!(g.raw_hz(700.).unwrap(),700.*slope);
 }
}

//! Portable R2.1 offline research engine.
//! Exactly one processing implementation feeds native staticlib/C ABI and wasm.
//! Not a realtime-safe VST processor: allocates, requires complete input buffers.
//! No product behavior for out-of-band energy, DC, Nyquist, or untracked residuals.

use std::f64::consts::PI;

mod stream;
pub use stream::Stream; // One canonical native/WASM spectral streaming processor.

/// Shared native/WASM default for the user-requested processing lower bound L.
/// This is a requested default, not proof of sub-Hz DSP resolution.
pub const DEFAULT_PROCESSING_LOW_HZ:f64=0.001;

/// Default upper processing frequency respects the strict Nyquist boundary.
/// A user-facing rail may impose its own gesture span, but never Fs * 0.45.
pub fn default_frequency_high(sample_rate:f64)->f64{
    if !sample_rate.is_finite()||sample_rate<=0.0{return f64::NAN;}
    16000.0_f64.min(f64::from_bits((sample_rate*0.5).to_bits()-1))
}

mod reflection;
/// Shared candidate v2 mapping geometry. Legacy entrypoints are unchanged.
pub mod mapping_v2;

const TAU: f64 = PI * 2.0;

#[derive(Clone, Copy, Debug)]
pub enum Progression { FoldHigh, Blend, FoldLow, Reciprocal }

#[derive(Clone, Copy, Debug)]
pub struct Settings {
    pub low: f64,
    pub high: f64,
    pub curvature: f64,
    pub invert: f64,
    pub mode: Progression,
    pub quality: u32,
}

#[derive(Clone, Copy)]
struct Complex { r: f64, i: f64 }
impl Complex {
    const ZERO: Self = Self {r: 0.0, i: 0.0};
    fn magnitude(self) -> f64 { self.r.hypot(self.i) }
    fn angle(self) -> f64 { self.i.atan2(self.r) }
}

#[derive(Clone, Copy, Debug)]
pub struct Quality { pub n: usize, pub hop: usize, pub max_peaks: usize, pub floor: f64 }
pub fn quality(index: u32) -> Option<Quality> {
    match index {
        0 => Some(Quality {n: 1024, hop: 256, max_peaks: 6, floor: 0.09}),
        1 => Some(Quality {n: 2048, hop: 256, max_peaks: 10, floor: 0.045}),
        2 => Some(Quality {n: 4096, hop: 512, max_peaks: 18, floor: 0.025}),
        _ => None
    }
}

fn coordinate(f: f64, low: f64, p: f64) -> f64 {
    let log = (f / low).ln();
    if p == 0.0 { log } else { (p * log).exp_m1() / p }
}

/// Shift a positive source frequency by a constant amount in the chosen
/// frequency coordinate. At p=0 this is multiplication by exp(shift);
/// at p=1 this is addition of shift*reference Hz. Intermediate p is
/// the identical log/expm1 coordinate family used by nonlinear warp.
/// Signed extension below zero is a mathematical convention: the audio
/// engine must still apply Reflect/Kill/Fade at the target-0 boundary.
/// An explicitly pivoted / sloped frequency-axis map.
/// pivot stays fixed when shift=0 and slope varies. slope=1 preserves the
/// previous pitch (p=0) / Hz translation (p=1) semantics.
/// Warning: slope != 1 changes harmonic spacing (a spectral tilt), not
/// a uniform pitch shift even on a log scale.
pub fn translate_frequency_affine(f:f64,pivot:f64,p:f64,shift:f64,slope:f64)->f64{
    if !f.is_finite()||f<=0.0||!pivot.is_finite()||pivot<=0.0||
       !p.is_finite()||!(0.0..=1.0).contains(&p)||
       !shift.is_finite()||shift.abs()>4.0||!slope.is_finite()||
       !(-4.0..=4.0).contains(&slope){return f64::NAN;}
    if slope==1.0&&shift==0.0{return f;}
    // C_p(pivot; pivot) = 0: the anchor's displacement is exactly shift.
    let u=slope*coordinate(f,pivot,p)+shift;
    if p==0.0{return pivot*u.exp();}
    let v=1.0+p*u;
    if v>=0.0{pivot*v.powf(1.0/p)}
    else{-pivot*(-v).powf(1.0/p)}
}
pub fn translate_frequency(f:f64,reference:f64,p:f64,shift:f64)->f64{
    translate_frequency_affine(f,reference,p,shift,1.0)
}
#[no_mangle]
pub extern "C" fn warp_translate_frequency(f:f64,reference:f64,p:f64,shift:f64)->f64{
    translate_frequency(f,reference,p,shift)
}
#[no_mangle]
pub extern "C" fn warp_translate_frequency_affine(
    f:f64,pivot:f64,p:f64,shift:f64,slope:f64)->f64{
    translate_frequency_affine(f,pivot,p,shift,slope)
}

pub fn translate_frequency_controls(f:f64,pivot:f64,slope:f64,reference:f64,p:f64,shift:f64)->f64{
 if !f.is_finite()||!pivot.is_finite()||!(0.0..=20000.0).contains(&pivot)
 || !slope.is_finite()||!(-4.0..=4.0).contains(&slope)
 || !reference.is_finite()||reference<=0.0
 || !p.is_finite()||!(0.0..=1.0).contains(&p)
 || !shift.is_finite()||shift.abs()>4.0{return f64::NAN;}
 let stretched=pivot+slope*(f-pivot);
 if p==1.0{return stretched+shift*reference;}
 if stretched<=0.0{return stretched;}
 translate_frequency(stretched,reference,p,shift)
}
#[no_mangle]
pub extern "C" fn warp_translate_frequency_controls(f:f64,pivot:f64,slope:f64,reference:f64,p:f64,shift:f64)->f64{
 translate_frequency_controls(f,pivot,slope,reference,p,shift)
}

pub fn translate_frequency_anchored(f:f64,anchor:f64,pivot:f64,slope:f64,reference:f64,p:f64,shift:f64)->f64{
    if !f.is_finite()||!anchor.is_finite()||!pivot.is_finite()
       ||!(0.0..=20000.0).contains(&pivot)||!slope.is_finite()
       ||!(-4.0..=4.0).contains(&slope)||!reference.is_finite()
       ||reference<=0.0||!p.is_finite()||!(0.0..=1.0).contains(&p)
       ||!shift.is_finite()||shift.abs()>4.0{return f64::NAN;}
    let value=pivot+slope*(f-anchor);
    if p==1.0{return value+shift*reference;}
    if value<=0.0{return value;}
    translate_frequency(value,reference,p,shift)
}
#[no_mangle]
pub extern "C" fn warp_translate_frequency_anchored(f:f64,anchor:f64,pivot:f64,slope:f64,reference:f64,p:f64,shift:f64)->f64{
    translate_frequency_anchored(f,anchor,pivot,slope,reference,p,shift)
}

// Distances on the physical power coordinate (f^p - 1)/p, up to a
// constant positive scale equivalent to the original f/L coordinate.
// Near adjacent floats log1p preserves the distance lost by ln(hi/lo).
fn log_distance(lo:f64,hi:f64)->f64{
    let delta=hi-lo;
    if delta<=lo{return (delta/lo).ln_1p()}
    let ratio=hi/lo;
    if ratio.is_finite(){ratio.ln()}else{hi.ln()-lo.ln()}
}
fn scale_log(f:f64,delta:f64)->f64{
    if delta.abs()<0.5{return f.mul_add(delta.exp_m1(),f)}
    let factor=delta.exp();
    let direct=f*factor;
    if factor.is_normal()&&direct.is_finite()&&direct>0.0{direct}else{(f.ln()+delta).exp()}
}
fn band_distance(lo:f64,hi:f64,p:f64)->f64{
    if p==1.0{return hi-lo}
    let d=log_distance(lo,hi);
    if p==0.0{return d}
    // (hi^p - lo^p)/p = hi^p * d * expm1(-p*d)/(-p*d).
    // Both factors remain bounded for positive finite Hz and 0<p<1.
    // The ratio form also avoids dividing an underflowed tiny p*d by p.
    let z=-p*d;
    let ratio=if z==0.0{1.0}else{z.exp_m1()/z};
    hi.powf(p)*(d*ratio)
}
fn band_travel(f:f64,delta:f64,p:f64)->f64{
    if delta==0.0{return f}
    if p==0.0{return scale_log(f,delta)}
    if p==1.0{return f+delta}
    // Same signed power-coordinate translation with unit reference.
    // For a validated in-band distance the positive result is bounded by H;
    // the caller corrects rounding at either endpoint, including overflow
    // when rounding a result at f64::MAX.
    mapping_v2::signed_shift(f,1.0,p,delta).unwrap_or(f64::INFINITY)
}
fn band_fraction(s:Settings,t:f64)->f64{
    if t==0.0{return s.low}
    if t==1.0{return s.high}
    let d=band_distance(s.low,s.high,s.curvature);
    // Start at the nearer endpoint, avoiding loss of the small remainder.
    let y=if t<=0.5{band_travel(s.low,t*d,s.curvature)}
        else{band_travel(s.high,-(1.0-t)*d,s.curvature)};
    y.clamp(s.low,s.high)
}
fn band_invert(f:f64,s:Settings)->f64{
    let (l,h,p,a)=(s.low,s.high,s.curvature,s.invert);
    let full=||if f==l{h}else if f==h{l}else{band_travel(l,band_distance(f,h,p),p).clamp(l,h)};
    if a==1.0{return full()}
    let y=match s.mode{
        Progression::Blend=>(1.0-a)*f+a*full(),
        Progression::Reciprocal=>{
            let inverted=full();
            let delta=if inverted>=f{log_distance(f,inverted)}else{-log_distance(inverted,f)};
            scale_log(f,a*delta)
        },
        Progression::FoldHigh|Progression::FoldLow=>{
            let d=band_distance(l,h,p);
            let shift=a*d;
            // a is at most one full interval: at most one reflection.
            // Choose an endpoint that does not subtract a large power
            // from a nearly equal one to reach a small positive result.
            if matches!(s.mode,Progression::FoldHigh){
                let right=band_distance(f,h,p);
                if shift<=right{band_travel(f,shift,p)}
                else if shift-right<=d*0.5{band_travel(h,-(shift-right),p)}
                else{band_travel(l,(1.0-a)*d+right,p)}
            }else{
                let left=band_distance(l,f,p);
                if shift>left{band_travel(l,shift-left,p)}
                else if shift<=left*0.5{band_travel(f,-shift,p)}
                else{band_travel(l,left-shift,p)}
            }
        }
    };
    // Every interpolation/reflection is mathematically within [L,H].
    // Correct only floating point rounding at the theoretical endpoints.
    y.clamp(l,h)
}

/// Research mapping is *only* defined for positive frequencies in [L,H].
pub fn map_frequency(f: f64, s: Settings) -> Result<f64, &'static str> {
    if !s.low.is_finite() || !s.high.is_finite() || s.low <= 0.0 || s.high <= s.low
        || !(0.0..=1.0).contains(&s.curvature) || !(0.0..=1.0).contains(&s.invert)
        || !f.is_finite() || f < s.low || f > s.high {
        return Err("invalid frequency or mapping domain");
    }
    if s.invert == 0.0 { return Ok(f); }
    Ok(band_invert(f,s))
}

/// Input-domain break location where the finite-range Fold changes direction.
/// FoldHigh: S_p^-1((1-a)*D); FoldLow: S_p^-1(a*D).
/// Blend has no fold point (None), and the two endpoints are valid at a=0 or a=1.
pub fn fold_frequency(s:Settings)->Option<f64>{
    if !s.low.is_finite() || !s.high.is_finite() || s.low<=0.0 || s.high<=s.low
       || !(0.0..=1.0).contains(&s.curvature) || !(0.0..=1.0).contains(&s.invert) {return None;}
    let t=match s.mode{
        Progression::FoldHigh=>1.0-s.invert,
        Progression::FoldLow=>s.invert,
        Progression::Blend | Progression::Reciprocal=>return None,
    };
    Some(band_fraction(s,t))
}
/// The sole possible interior turning point of the inversion stage.
/// For Fold the existing hinge is also the reflection-distance reference.
/// Blend has a minimum for p<1; Reciprocal has a maximum for p>0.
/// Identity, full non-Fold inversion and the constant/linear limits have
/// no isolated interior extremum. The domain has already been validated
/// by map_frequency when preparing a Geometry.
fn inversion_critical_frequency(s:Settings)->Option<f64>{
    let (p,a)=(s.curvature,s.invert);
    if a==0.0{return None}
    if matches!(s.mode,Progression::FoldHigh|Progression::FoldLow){return fold_frequency(s)}
    if a==1.0{return None}
    let correction=match s.mode{
        Progression::Reciprocal if p>0.0=>{
            // I(f)^p + f^p = L^p + H^p;
            // d ln(G)/d ln(f) = 1-a-a*(f/I)^p.
            // Thus f^p=(1-a)*(L^p+H^p).
            (1.0-2.0*a).ln_1p()/p
        },
        Progression::Blend if p<1.0=>{
            // G'=1-a-a*(f/I)^(p-1). Let r=ln(f/I) at G'=0.
            let r=(a.ln()-(-a).ln_1p())/(1.0-p);
            let z=p*r;
            // f=c*(2*sigmoid(z))^(1/p). Evaluate the logarithm
            // without cancellation as p tends to zero.
            if z.abs()<f64::EPSILON{0.5*r}
            else if z.abs()<=1.0{r*((0.5*z).tanh().ln_1p()/z)}
            else if z>0.0{(std::f64::consts::LN_2-(-z).exp().ln_1p())/p}
            else{(std::f64::consts::LN_2+z-z.exp().ln_1p())/p}
        },
        _=>return None,
    };
    let f=scale_log(band_fraction(s,0.5),correction);
    if f.is_finite()&&f>s.low&&f<s.high{Some(f)}else{None}
}
#[no_mangle]
pub extern "C" fn warp_fold_frequency(low:f64,high:f64,p:f64,invert:f64,mode:u32)->f64{
    let s=Settings{low,high,curvature:p,invert,
        mode:match mode{1=>Progression::Blend,2=>Progression::FoldLow,3=>Progression::Reciprocal,_=>Progression::FoldHigh},
        quality:0};
    fold_frequency(s).unwrap_or(f64::NAN)
}
/// Input reference for the invert slider: Fold kink for two Fold modes;
/// coordinate inversion fixed point C^-1(D/2) for reciprocal interpolation.
/// Linear Blend has no unique fold/fixed marker within the slider's meaning.
#[no_mangle]
pub extern "C" fn warp_invert_reference_frequency(low:f64,high:f64,p:f64,a:f64,mode:u32)->f64{
    if !(low>0.0&&high>low&&p.is_finite()&&(0.0..=1.0).contains(&p)
        &&a.is_finite()&&(0.0..=1.0).contains(&a)){return f64::NAN;}
    if mode==3{
        if !low.is_finite()||!high.is_finite(){return f64::NAN}
        return band_fraction(Settings{low,high,curvature:p,invert:a,mode:Progression::Reciprocal,quality:0},0.5);
    }
    warp_fold_frequency(low,high,p,a,mode)
}


/// In-place radix-2 DFT over complex samples.
fn fft(samples: &mut [Complex], inverse: bool) {
    let n = samples.len();
    debug_assert!(n.is_power_of_two());
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while (j & bit) != 0 { j ^= bit; bit >>= 1; }
        j ^= bit;
        if i < j { samples.swap(i, j); }
    }
    let mut len = 2;
    while len <= n {
        let theta = if inverse {TAU / len as f64} else {-TAU / len as f64};
        let rot = Complex{r:theta.cos(), i:theta.sin()};
        for base in (0..n).step_by(len) {
            let mut w = Complex{r:1.0,i:0.0};
            for pos in 0..len / 2 {
                let a = base + pos;
                let b = a + len / 2;
                let t = Complex{
                    r: w.r * samples[b].r - w.i * samples[b].i,
                    i: w.r * samples[b].i + w.i * samples[b].r,
                };
                let u = samples[a];
                samples[a] = Complex{r:u.r + t.r,i:u.i + t.i};
                samples[b] = Complex{r:u.r - t.r,i:u.i - t.i};
                w = Complex{
                    r: w.r * rot.r - w.i * rot.i,
                    i: w.r * rot.i + w.i * rot.r
                };
            }
        }
        len *= 2;
    }
    if inverse {
        for z in samples { z.r /= n as f64; z.i /= n as f64; }
    }
}

#[derive(Clone, Copy)]
struct Track {frequency:f64, difference:f64, phase_shift:f64}

pub struct ResultAudio { pub channels: Vec<Vec<f32>>, pub frames: usize, pub peaks: usize }

/// Offline whole-buffer processing, not realtime safe.
/// Channels must have matching sample counts and source rate.
pub fn process(source: &[Vec<f32>], sample_rate: f64, s: Settings) -> Result<ResultAudio, &'static str> {
    process_with_outside(source, sample_rate, s, 0)
}

/// Outside band 0=Kill (research previous behavior); 1=Pass unaffected spectral material.
/// Outside-band Pass uses the complement of the STFT input spectrum. It is not
/// a separate raw Dry overlay (which would duplicate the transformed band).
pub fn process_with_outside(source: &[Vec<f32>], sample_rate: f64, s: Settings, outside: u32) -> Result<ResultAudio, &'static str> {
    if outside > 1 { return Err("invalid outside band mode"); }
    if source.is_empty() || source.len() > 2 ||
        !sample_rate.is_finite() || sample_rate <= 0.0 ||
        !s.high.is_finite() || s.high >= sample_rate/2.0 ||
        source[0].is_empty() || source.iter().any(|c| c.len()!=source[0].len() || c.iter().any(|x| !x.is_finite())) {
        return Err("invalid audio buffer or sample rate");
    }
    let q = quality(s.quality).ok_or("unknown quality tier")?;
    if source[0].len() < q.n || source[0].len() > (sample_rate * 180.0) as usize {
        return Err("audio length outside research bounds");
    }
    map_frequency(s.low, s)?;
    let length=source[0].len();
    let channel_count=source.len();
    let left=q.n/2;
    let extra=(q.hop - length % q.hop) % q.hop;
    let total=length + q.n + extra;
    let mut signal=vec![vec![0.0f64;total];channel_count];
    for c in 0..channel_count {
        for i in 0..length {signal[c][i+left]=source[c][i] as f64;}
    }
    let mut output=vec![vec![0.0f64;total];channel_count];
    let mut weights=vec![0.0f64;total];
    let window:Vec<f64>=(0..q.n)
        .map(|i| 0.5-0.5*(TAU * i as f64 / q.n as f64).cos()).collect();
    let local:Vec<f64>=(0..q.n)
        .map(|i| (i as f64 - q.n as f64/2.0)/sample_rate).collect();
    let bin_width=sample_rate/q.n as f64;
    let hop_seconds=q.hop as f64/sample_rate;
    let half=q.n/2;
    let mut previous:Option<Vec<Vec<Complex>>>=None;
    let mut tracks:Vec<Track>=Vec::new();
    let mut nframes=0usize;
    let mut npeak=0usize;

    for start in (0..=total-q.n).step_by(q.hop) {
        let mut spectra=vec![vec![Complex::ZERO;q.n];channel_count];
        for c in 0..channel_count {
            for i in 0..q.n {
                spectra[c][i].r=signal[c][start+i] * window[i];
            }
            fft(&mut spectra[c],false);
        }
        let mut magnitude=vec![0.0;half+1];
        let mut highest: f64=0.0;
        for k in 1..half {
            let squared=(0..channel_count).map(|c| {
                let z=spectra[c][k]; z.r*z.r + z.i*z.i
            }).sum::<f64>();
            magnitude[k]=squared.sqrt();
            highest=highest.max(magnitude[k]);
        }
        let threshold=(highest*q.floor).max(1e-10);
        let mut peaks:Vec<usize>=(2..half-1)
            .filter(|&k| magnitude[k]>=threshold &&
                magnitude[k]>=magnitude[k-1] && magnitude[k]>magnitude[k+1]).collect();
        peaks.sort_by(|&a,&b| magnitude[b].total_cmp(&magnitude[a]));
        peaks.truncate(q.max_peaks);
        peaks.sort_unstable();

        let mut frame_output=vec![vec![0.0f64;q.n];channel_count];
        let mut new_tracks=Vec::new();
        let mut used=vec![false;tracks.len()];
        for (j,&k) in peaks.iter().enumerate() {
            let ch= if spectra[0][k].magnitude()>1e-10 {0} else {channel_count-1};
            let phase=spectra[ch][k].angle();
            let frequency=if let Some(ref prev)=previous {
                if prev[ch][k].magnitude()>=1e-8 {
                    let delta=(phase-prev[ch][k].angle()-TAU*k as f64*q.hop as f64/q.n as f64
                        + PI).rem_euclid(TAU)-PI;
                    k as f64 * bin_width + delta/(TAU*hop_seconds)
                } else {
                    interpolated_frequency(k,&magnitude,bin_width)
                }
            } else {
                interpolated_frequency(k,&magnitude,bin_width)
            };
            if !frequency.is_finite() || frequency < s.low || frequency > s.high {continue;}
            let target=map_frequency(frequency,s)?;
            if target <= 0.0 || target >= sample_rate/2.0 {continue;}
            let difference=target-frequency;
            let mut best=(f64::INFINITY, None);
            for (index,old) in tracks.iter().enumerate() {
                let distance=(frequency-old.frequency).abs();
                if !used[index] && distance<best.0 {best=(distance,Some(index));}
            }
            let mut phase_shift=0.0;
            let mut slope=0.0;
            if let Some(index)=best.1 {
                if best.0<(3.0*bin_width).max(0.05*frequency) {
                    used[index]=true;
                    let old=tracks[index];
                    phase_shift=old.phase_shift + PI*(old.difference+difference)*hop_seconds;
                    slope=(difference-old.difference)/hop_seconds;
                }
            }
            new_tracks.push(Track{frequency,difference,phase_shift});
            let left_bin=(k.saturating_sub(3)).max(
                if j==0 {1} else {(peaks[j-1]+k)/2+1});
            let right_bin=(k+4).min(
                if j+1==peaks.len() {half} else {(peaks[j+1]+k)/2+1});
            if left_bin>=right_bin {continue;}
            let carriers:Vec<(f64,f64)>=local.iter().map(|&t| {
                let angle=TAU*difference*t+PI*slope*t*t+phase_shift;
                (angle.cos(),angle.sin())
            }).collect();
            for c in 0..channel_count {
                let mut partial=vec![Complex::ZERO;q.n];
                for k in left_bin..right_bin {
                    partial[k]=Complex{r:2.0*spectra[c][k].r,i:2.0*spectra[c][k].i};
                }
                fft(&mut partial,true);
                for i in 0..q.n {
                    frame_output[c][i]+=partial[i].r*carriers[i].0-partial[i].i*carriers[i].1;
                }
            }
        }
        // Optional out-of-band passthrough: complementary input spectrum.
        // Reconstruct real IFFT using symmetric bins. Bins within the mapped
        // band are never also passed through, avoiding large duplicated energy.
        if outside == 1 {
            for c in 0..channel_count {
                let mut complement = vec![Complex::ZERO; q.n];
                for k in 0..=half {
                    let frequency = k as f64 * bin_width;
                    if frequency < s.low || frequency > s.high {
                        complement[k] = spectra[c][k];
                        if k > 0 && k < half { complement[q.n-k] = spectra[c][q.n-k]; }
                    }
                }
                fft(&mut complement, true);
                for i in 0..q.n { frame_output[c][i] += complement[i].r; }
            }
        }
        for i in 0..q.n {
            let place=start+i; let w=window[i];
            weights[place]+=w*w;
            for c in 0..channel_count {output[c][place]+=frame_output[c][i]*w;}
        }
        npeak+=new_tracks.len();
        tracks=new_tracks;
        previous=Some(spectra);
        nframes+=1;
    }
    let result=(0..channel_count).map(|c| {
        (0..length).map(|i| {
            let j=i+left;
            if weights[j]>1e-9 {(output[c][j]/weights[j]) as f32} else {0.0}
        }).collect::<Vec<f32>>()
    }).collect();
    Ok(ResultAudio{channels:result,frames:nframes,peaks:npeak})
}
fn interpolated_frequency(k:usize,magnitude:&[f64],bin_width:f64)->f64 {
    let l=magnitude[k-1].max(1e-12).ln();
    let m=magnitude[k].max(1e-12).ln();
    let r=magnitude[k+1].max(1e-12).ln();
    let d=l-2.0*m+r;
    let fraction=if d.abs()>1e-10 {(0.5*(l-r)/d).clamp(-0.5,0.5)} else {0.0};
    (k as f64+fraction)*bin_width
}

/// This native C ABI is also exported by wasm32, keeping one actual algorithm.
/// Planar contiguous channels: [all left samples][all right samples].
#[no_mangle]
pub extern "C" fn warp_map_frequency(f:f64,low:f64,high:f64,p:f64,amount:f64,mode:u32)->f64 {
    map_frequency(f,Settings{low,high,curvature:p,invert:amount,
        mode:match mode {1=>Progression::Blend,2=>Progression::FoldLow,3=>Progression::Reciprocal,_=>Progression::FoldHigh},quality:1})
        .unwrap_or(f64::NAN)
}
#[no_mangle]
pub extern "C" fn warp_alloc_f32(count:u32)->*mut f32 {
    if count==0 || count>40_000_000 {return std::ptr::null_mut();}
    let mut mem=Vec::<f32>::with_capacity(count as usize);
    let ptr=mem.as_mut_ptr();
    std::mem::forget(mem);
    ptr
}
/// # Safety
/// The allocation pointer/count must originate from warp_alloc_f32 exactly once.
#[no_mangle]
pub unsafe extern "C" fn warp_free_f32(ptr:*mut f32,count:u32) {
    if !ptr.is_null() && count>0 {
        let _=Vec::<f32>::from_raw_parts(ptr,0,count as usize);
    }
}
/// Return 0 on success; negative on invalid buffers/parameters or research bounds.
/// # Safety
/// Input and output must be non-overlapping valid count*frames f32 arrays.
#[no_mangle]
pub unsafe extern "C" fn warp_process_f32(
    input:*const f32, output:*mut f32, frames:u32, channels:u32,
    sample_rate:f64, low:f64, high:f64, curvature:f64,
    invert:f64, mode:u32, quality_index:u32,
)->i32 {
    warp_process_f32_ex(input,output,frames,channels,sample_rate,low,high,curvature,invert,mode,quality_index,0)
}

/// Same native/wasm DSP core with selectable outside-band handling.
/// # Safety
/// Inputs and outputs must be non-overlapping valid planar f32 buffers.
#[no_mangle]
pub unsafe extern "C" fn warp_process_f32_ex(
    input:*const f32, output:*mut f32, frames:u32, channels:u32,
    sample_rate:f64, low:f64, high:f64, curvature:f64,
    invert:f64, mode:u32, quality_index:u32, outside:u32,
)->i32 {
    if input.is_null() || output.is_null() || frames==0 || !(1..=2).contains(&channels)
       || (frames as usize).saturating_mul(channels as usize)>40_000_000 { return -1; }
    let len=frames as usize;
    let input=std::slice::from_raw_parts(input,len*channels as usize);
    let channels_in=(0..channels as usize).map(|c| {
        input[c*len..(c+1)*len].to_vec()
    }).collect::<Vec<_>>();
    let settings=Settings{low,high,curvature,invert,
        mode:match mode {1=>Progression::Blend,2=>Progression::FoldLow,3=>Progression::Reciprocal,_=>Progression::FoldHigh},
        quality:quality_index};
    match process_with_outside(&channels_in,sample_rate,settings,outside) {
        Err(_)=>-2,
        Ok(rendered)=>{
            let dest=std::slice::from_raw_parts_mut(output,len*channels as usize);
            for (c,part) in rendered.channels.iter().enumerate() {
                dest[c*len..(c+1)*len].copy_from_slice(part);
            }
            0
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    fn config()->Settings {
        Settings{low:20.0,high:3000.0,curvature:1.0,invert:1.0,
            mode:Progression::FoldHigh,quality:0}
    }
    fn tone(freq:f64,phase:f64,gain:f64,n:usize)->Vec<f32>{
        (0..n).map(|i| (gain*(TAU*freq*i as f64/8192.0+phase).cos()) as f32).collect()
    }
    fn recorded_wav_pcm16()->(Vec<f32>,f64){
        let path=PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../web-demo/test-fixtures/meta-piano-a0-cc0-3s-48khz.wav");
        let bytes=std::fs::read(&path).expect("read CC0 recorded piano fixture");
        assert_eq!(&bytes[0..4],b"RIFF");assert_eq!(&bytes[8..12],b"WAVE");
        let mut offset=12usize;let mut rate=0u32;let mut channels=0u16;let mut bits=0u16;
        let mut codec=0u16;let mut data=None;
        while offset+8<=bytes.len(){
            let id=&bytes[offset..offset+4];
            let size=u32::from_le_bytes(bytes[offset+4..offset+8].try_into().unwrap()) as usize;
            let begin=offset+8;let end=begin+size;assert!(end<=bytes.len(),"valid WAV chunk bounds");
            if id==b"fmt "{
                codec=u16::from_le_bytes(bytes[begin..begin+2].try_into().unwrap());
                channels=u16::from_le_bytes(bytes[begin+2..begin+4].try_into().unwrap());
                rate=u32::from_le_bytes(bytes[begin+4..begin+8].try_into().unwrap());
                bits=u16::from_le_bytes(bytes[begin+14..begin+16].try_into().unwrap());
            }else if id==b"data"{data=Some((begin,end));break;}
            offset=end+(size&1);
        }
        assert_eq!(codec,1,"linear PCM WAV");assert_eq!(channels,1,"mono source recording");
        assert_eq!(rate,48000);assert_eq!(bits,16);
        let (begin,end)=data.expect("WAV audio data chunk");
        let pcm=bytes[begin..end].chunks_exact(2)
            .map(|sample|i16::from_le_bytes([sample[0],sample[1]]) as f32/32768.0).collect();
        (pcm,rate as f64)
    }
    fn measured_peak(signal:&[f32],rate:f64,start:usize,end:usize,
        low:f64,high:f64,step:f64)->(f64,f64){
        assert!(end<=signal.len()&&end>start);
        let length=end-start;
        let window=(0..length).map(|i|0.5-0.5*(TAU*i as f64/(length-1) as f64).cos())
            .collect::<Vec<_>>();
        let mut best=(0.0,0.0);
        let mut hz=low;
        while hz<=high{
            let omega=TAU*hz/rate;let coefficient=2.0*omega.cos();
            let (mut prior,mut before_prior)=(0.0,0.0);
            for i in 0..length{
                let next=signal[start+i] as f64*window[i]+coefficient*prior-before_prior;
                before_prior=prior;prior=next;
            }
            let power=prior*prior+before_prior*before_prior-coefficient*prior*before_prior;
            if power>best.1{best=(hz,power);}
            hz+=step;
        }
        (best.0,best.1.sqrt())
    }
    #[test]
    fn finite_endpoint_scales_do_not_require_a_finite_ratio_or_period(){
        let modes=[Progression::FoldHigh,Progression::FoldLow,Progression::Blend,Progression::Reciprocal];
        for p in [0.,1.]{
            for mode in modes{
                let s=Settings{low:0.001,high:f64::MAX,curvature:p,invert:1.,mode,quality:0};
                assert_eq!(map_frequency(s.low,s).unwrap(),s.high);
                assert_eq!(map_frequency(s.high,s).unwrap(),s.low);
                let f=1e155;
                let expected=if p==0.0{(s.high/f)*s.low}else{s.high-f+s.low};
                let y=map_frequency(f,s).unwrap();
                assert!((y/expected-1.).abs()<5e-13,"p={p} y={y} expected={expected}");
                for a in [0.25,0.5,0.75]{
                    let y=map_frequency(f,Settings{invert:a,..s}).unwrap();
                    assert!(y.is_finite()&&y>=s.low&&y<=s.high);
                }
            }
            let center=warp_invert_reference_frequency(0.001,f64::MAX,p,0.5,3);
            let expected=if p==0.0{0.001_f64.sqrt()*f64::MAX.sqrt()}else{f64::MAX*0.5};
            assert!((center/expected-1.).abs()<5e-13);
            let l=1e300_f64;let h=f64::from_bits(l.to_bits()+1);
            for mode in modes{
                let s=Settings{low:l,high:h,curvature:p,invert:1.,mode,quality:0};
                assert_eq!(map_frequency(l,s).unwrap(),h);
                assert_eq!(map_frequency(h,s).unwrap(),l);
                let y=map_frequency(l,Settings{invert:0.5,..s}).unwrap();
                assert!(y>=l&&y<=h);
            }
            let tiny=f64::from_bits(1);let h=1e-200;
            let s=Settings{low:tiny,high:h,curvature:p,invert:1.,mode:Progression::Reciprocal,quality:0};
            assert_eq!(map_frequency(tiny,s).unwrap(),h);
            assert_eq!(map_frequency(h,s).unwrap(),tiny);
        }
        // A true fold and its marker agree, including an enormous period.
        for p in [0.,1.]{
            for mode in [Progression::FoldHigh,Progression::FoldLow]{
                let s=Settings{low:0.001,high:f64::MAX,curvature:p,invert:0.25,mode,quality:0};
                let hinge=fold_frequency(s).unwrap();
                let y=map_frequency(hinge,s).unwrap();
                let expected=if matches!(mode,Progression::FoldHigh){s.high}else{s.low};
                // Linear/log travel can be ill-conditioned near a fold
                // with an extreme ratio: compare in the underlying scale.
                let error=band_distance(y.min(expected),y.max(expected),p);
                assert!(error<=1e-12*band_distance(s.low,s.high,p),"p={p} {mode:?} {y}");
            }
        }
    }
    #[test]
    fn middle_power_scales_use_finite_distances_and_keep_the_log_limit(){
        let l=0.001_f64;let h=f64::MAX;
        let modes=[Progression::FoldHigh,Progression::FoldLow,Progression::Blend,Progression::Reciprocal];
        for p in [f64::from_bits(1),1e-300,1e-12,0.125,0.25,0.5,0.9,1.0-f64::EPSILON]{
            for mode in modes{
                let s=Settings{low:l,high:h,curvature:p,invert:1.,mode,quality:0};
                assert_eq!(map_frequency(l,s).unwrap(),h);
                assert_eq!(map_frequency(h,s).unwrap(),l);
                let mut prev=h;
                for f in [l,1.,1e100,1e155,h*0.25,h*0.99,h]{
                    let y=map_frequency(f,s).unwrap();
                    assert!(y.is_finite()&&y>=l&&y<=prev,"p={p}, f={f}, y={y}, prev={prev}");
                    prev=y;
                    for a in [0.25,0.5,0.75]{
                        let y=map_frequency(f,Settings{invert:a,..s}).unwrap();
                        assert!(y.is_finite()&&y>=l&&y<=h);
                    }
                }
                let center=warp_invert_reference_frequency(l,h,p,0.5,3);
                assert!(center.is_finite()&&center>=l&&center<=h);
                if p<=1e-300{
                    let y=map_frequency(1e155,s).unwrap();
                    assert!((y/((h/1e155)*l)-1.).abs()<5e-12);
                }
            }
            let lo=1e300_f64;let hi=f64::from_bits(lo.to_bits()+1);
            let s=Settings{low:lo,high:hi,curvature:p,invert:1.,mode:Progression::FoldHigh,quality:0};
            assert_eq!(map_frequency(lo,s).unwrap(),hi);
            assert_eq!(map_frequency(hi,s).unwrap(),lo);
            assert!(band_distance(lo,hi,p)>0.);
        }
        // Independent square-root oracle: rationalize the subtraction
        // rather than lose the small distance near the upper endpoint.
        for f in [h*0.25,h*0.99,f64::from_bits(h.to_bits()-1)]{
            let expected=(l.sqrt()+(h-f)/(h.sqrt()+f.sqrt())).powi(2);
            let s=Settings{low:l,high:h,curvature:0.5,invert:1.,mode:Progression::Reciprocal,quality:0};
            let y=map_frequency(f,s).unwrap();
            assert!((y/expected-1.).abs()<5e-12,"f={f} y={y} expected={expected}");
        }
        let center=warp_invert_reference_frequency(l,h,0.5,0.5,3);
        let expected=(l.sqrt()*0.5+h.sqrt()*0.5).powi(2);
        assert!((center/expected-1.).abs()<5e-12);
    }
    #[test]
    fn inversion_critical_points_match_derivative_oracles(){
        let s=Settings{low:1.,high:100.,curvature:0.5,invert:0.4,mode:Progression::Reciprocal,quality:0};
        for p in [0.25,0.5,0.75,1.]{
            let s=Settings{curvature:p,..s};
            let expected=((1.0-s.invert)*(s.low.powf(p)+s.high.powf(p))).powf(1.0/p);
            if expected>s.low&&expected<s.high{
                let f=inversion_critical_frequency(s).unwrap();
                assert!((f/expected-1.).abs()<1e-12);
                let y=map_frequency(f,s).unwrap();
                assert!(y>=map_frequency(f*0.99,s).unwrap()&&y>=map_frequency(f*1.01,s).unwrap());
            }else{assert!(inversion_critical_frequency(s).is_none());}
        }
        for p in [0.,1e-300,0.25,0.5,0.75]{
            let s=Settings{curvature:p,mode:Progression::Blend,..s};
            let ratio=(s.invert/(1.0-s.invert)).powf(1.0/(1.0-p));
            let expected=if p<=1e-300{(s.low*s.high*ratio).sqrt()}else{
                let q=ratio.powf(p);((s.low.powf(p)+s.high.powf(p))*q/(1.0+q)).powf(1.0/p)
            };
            let f=inversion_critical_frequency(s).unwrap();
            assert!((f/expected-1.).abs()<1e-12);
            let y=map_frequency(f,s).unwrap();
            assert!(y<=map_frequency(f*0.99,s).unwrap()&&y<=map_frequency(f*1.01,s).unwrap());
        }
        assert!(inversion_critical_frequency(Settings{curvature:0.,..s}).is_none());
        assert!(inversion_critical_frequency(Settings{curvature:1.,mode:Progression::Blend,..s}).is_none());
        assert!(inversion_critical_frequency(Settings{invert:1.,..s}).is_none());
        assert!(inversion_critical_frequency(Settings{invert:0.,..s}).is_none());
    }
    #[test]
    fn exact_curve() {
        let s=config();
        assert!((map_frequency(500.0,s).unwrap()-2520.0).abs()<1e-9);
        for p in [0.0,0.00001,0.5,1.0] {
            let settings=Settings{curvature:p,..s};
            let g=map_frequency(700.0,settings).unwrap();
            assert!((map_frequency(g,settings).unwrap()-700.0).abs()<1e-7);
        }
    }
    #[test]
    fn tone_and_stereo_survive() {
        let channels=vec![tone(500.0,0.0,0.7,4096),tone(500.0,0.5,0.52,4096)];
        let result=process(&channels,8192.0,config()).unwrap();
        assert_eq!(result.channels.len(),2);
        let channel=&result.channels[0];
        let rms=(channel.iter().map(|&x| (x as f64)*(x as f64)).sum::<f64>()/channel.len() as f64).sqrt();
        assert!(rms>0.30,"output rms {rms}");
        let mut spectrum=channel.iter().map(|&x| Complex{r:x as f64,i:0.0}).collect::<Vec<_>>();
        fft(&mut spectrum,false);
        let peak=(1..2048).max_by(|&a,&b| spectrum[a].magnitude().total_cmp(&spectrum[b].magnitude())).unwrap();
        assert!((peak as i32-1260).abs()<3,"got {peak} instead of 1260 (2520 Hz)");
        let mut right=result.channels[1].iter().map(|&x|Complex{r:x as f64,i:0.0}).collect::<Vec<_>>();
        fft(&mut right,false);
        let a=spectrum[peak].angle();
        let b=right[peak].angle();
        let phase=(b-a+PI).rem_euclid(TAU)-PI;
        assert!((phase-0.5).abs()<0.12,"stereo phase mismatch: {phase}");
    }
    #[test]
    fn h_and_l_folds_have_same_endpoints_but_different_midpoint() {
        let s=config();
        let value=200.0;
        for mode in [Progression::FoldHigh, Progression::FoldLow, Progression::Blend, Progression::Reciprocal] {
            let initial=map_frequency(value,Settings{mode,invert:0.0,..s}).unwrap();
            let full=map_frequency(value,Settings{mode,invert:1.0,..s}).unwrap();
            assert!((initial-value).abs()<1e-7);
            assert!((full-(s.low+s.high-value)).abs()<1e-7);
        }
        let at_half=Settings{invert:0.5,..s};
        let hi=map_frequency(value,at_half).unwrap();
        let lo=map_frequency(value,Settings{mode:Progression::FoldLow,..at_half}).unwrap();
        assert!((hi-lo).abs()>100.0);
    }
    #[test]
    fn reciprocal_mapping_interpolates_geometrically_without_changing_full_inverse(){
        let low=100.0;let high=1600.0;
        for p in [0.0,0.25,0.5,1.0]{
            for f in [100.0,160.0,400.0,800.0,1600.0]{
                let s=Settings{low,high,curvature:p,invert:0.0,
                    mode:Progression::Reciprocal,quality:0};
                let initial=map_frequency(f,s).unwrap();
                let inverted=map_frequency(f,Settings{invert:1.0,..s}).unwrap();
                let midpoint=map_frequency(f,Settings{invert:0.5,..s}).unwrap();
                assert!((initial-f).abs()<1e-9);
                let old_full=map_frequency(f,Settings{mode:Progression::Blend,invert:1.0,..s}).unwrap();
                assert!((inverted-old_full).abs()<1e-6);
                assert!((midpoint-(f*inverted).sqrt()).abs()<1e-6);
            }
            let marker=warp_invert_reference_frequency(low,high,p,0.35,3);
            assert!(marker>low&&marker<high);
            assert!((map_frequency(marker,Settings{low,high,curvature:p,
                    invert:1.0,mode:Progression::Reciprocal,quality:0}).unwrap()-marker).abs()<1e-6);
            assert!(warp_invert_reference_frequency(low,high,p,0.35,1).is_nan());
        }
        assert!((warp_invert_reference_frequency(low,high,0.0,0.5,3)-400.0).abs()<1e-9);
    }
    #[test]
    fn outside_pass_preserves_a_high_outside_tone_while_kill_removes_it() {
        let original=vec![tone(3700.0,0.0,0.5,4096)];
        let no=process_with_outside(&original,8192.0,config(),0).unwrap();
        let yes=process_with_outside(&original,8192.0,config(),1).unwrap();
        let rms=|x:&Vec<f32>| (x.iter().map(|v| (*v as f64).powi(2)).sum::<f64>()/x.len() as f64).sqrt();
        assert!(rms(&no.channels[0]) < 0.06);
        assert!(rms(&yes.channels[0]) > 0.28);
    }
    #[test]
    fn fold_breakpoint_is_single_source_for_visual_and_ring_coupling(){
        let s=Settings{low:100.0,high:1000.0,curvature:1.0,invert:0.25,
            mode:Progression::FoldHigh,quality:0};
        let high_side=fold_frequency(s).unwrap();
        assert!((high_side-775.0).abs()<1e-9);
        let low_side=fold_frequency(Settings{mode:Progression::FoldLow,..s}).unwrap();
        assert!((low_side-325.0).abs()<1e-9);
        assert!(fold_frequency(Settings{mode:Progression::Blend,..s}).is_none());
        assert!((warp_fold_frequency(100.0,1000.0,1.0,0.25,0)-775.0).abs()<1e-9);
    }
    #[test]
    fn affine_axis_is_pivot_anchored_and_preserves_pitch_hz_extremes(){
        let pivot=500.0;
        for p in [0.0,0.25,0.5,1.0] {
            assert!((translate_frequency_affine(pivot,pivot,p,0.0,3.0)-pivot).abs()<1e-8);
            assert!((translate_frequency_affine(pivot,pivot,p,0.3,3.0)
                    -translate_frequency_affine(pivot,pivot,p,0.3,1.0)).abs()<1e-8);
        }
        assert!((warp_translate_frequency_affine(250.0,500.0,0.0,0.0,2.0)-125.0).abs()<1e-7);
        assert!((warp_translate_frequency_affine(750.0,500.0,1.0,0.0,2.0)-1000.0).abs()<1e-7);
        assert!((warp_translate_frequency_affine(500.0,500.0,0.0,(2.0f64).ln(),1.0)-1000.0).abs()<1e-7);
        assert!((warp_translate_frequency_affine(500.0,500.0,1.0,0.2,1.0)-600.0).abs()<1e-7);
        assert!(warp_translate_frequency_affine(500.0,0.0,0.0,0.0,1.0).is_nan());
    }
    #[test]
    fn unified_axis_translation_pitch_at_log_and_hz_at_linear(){
        let f=400.0;let reference=200.0;let shift=0.5;
        assert!((translate_frequency(f,reference,0.0,shift)-f*shift.exp()).abs()<1e-8);
        assert!((translate_frequency(f,reference,1.0,shift)-(f+100.0)).abs()<1e-8);
        assert!((translate_frequency(f,reference,0.5,0.0)-f).abs()<1e-8);
        let mid=translate_frequency(f,reference,0.5,shift);
        assert!(mid>f+100.0 && mid<f*shift.exp());
        assert!((warp_translate_frequency(f,reference,1.0,-2.5)+100.0).abs()<1e-8);
    }
    #[test]
    fn signed_physical_slope_zero_and_negative_preserve_anchor_and_old_identity() {
        for p in [0.0,0.5,1.0] {
            assert!((warp_translate_frequency_anchored(500.0,500.0,350.0,1.0,350.0,p,0.0)-350.0).abs()<1e-8);
            assert!((warp_translate_frequency_anchored(250.0,350.0,350.0,1.0,350.0,p,0.0)-250.0).abs()<1e-8);
            assert!((warp_translate_frequency_anchored(500.0,350.0,350.0,0.0,350.0,p,0.0)-350.0).abs()<1e-8);
            assert!((warp_translate_frequency_anchored(500.0,350.0,350.0,-1.0,350.0,p,0.0)-200.0).abs()<1e-8);
            assert!((warp_translate_frequency_anchored(750.0,350.0,350.0,-1.0,350.0,p,0.0)+50.0).abs()<1e-8);
        }
        assert!((warp_translate_frequency_controls(500.0,350.0,-1.0,350.0,1.0,0.0)-200.0).abs()<1e-8);
        assert!((warp_translate_frequency_controls(750.0,350.0,-1.0,350.0,1.0,0.0)+50.0).abs()<1e-8);
        assert!((warp_translate_frequency_controls(500.0,350.0,0.0,350.0,1.0,0.0)-350.0).abs()<1e-8);
        assert!(warp_translate_frequency_controls(500.0,350.0,-4.001,350.0,1.0,0.0).is_nan());
        assert!((warp_translate_frequency_affine(250.0,500.0,1.0,0.0,-1.0)-750.0).abs()<1e-8);
    }
    #[test]
    fn c_abi_works() {
        let input=tone(500.0,0.0,1.0,4096);
        let mut output=vec![0.0;input.len()];
        let status=unsafe{warp_process_f32(input.as_ptr(),output.as_mut_ptr(),
            input.len() as u32,1,8192.0,20.0,3000.0,1.0,1.0,0,0)};
        assert_eq!(status,0);
        assert!(output.iter().map(|x|x.abs()).fold(0.0f32,f32::max)>0.5);
    }
    #[test]
    fn recorded_cc0_a0_pcm_moves_under_24hz_and_keeps_upper_partials(){
        let (input,rate)=recorded_wav_pcm16();
        let frame=(rate as usize)/2;
        let source=measured_peak(&input,rate,frame,3*frame,25.0,30.0,0.05);
        assert!((26.0..=29.0).contains(&source.0),
            "recorded piano A0 input peak should be near 27.5Hz: {source:?}");
        let bands=[(100.0,180.0),(180.0,300.0),(300.0,500.0),(500.0,1000.0)];
        let source_partials=bands.map(|(low,high)|
            measured_peak(&input,rate,frame,3*frame,low,high,2.0));
        let meaningful=source_partials.iter().filter(|partial|partial.1>source.1*0.01).count();
        assert!(meaningful>=2,
            "recorded piano fixture must contain multiple measurable upper partials: low={source:?}, upper={source_partials:?}");

        // The existing workbench plan for F=23, H=19, m=1 yields r=19/23,
        // shift=0, and R=19Hz. Process recorded PCM through the shared Rust
        // stream engine; no generated tone or parallel DSP is involved.
        let expected=source.0*19.0/23.0;
        let mut measurements=Vec::new();
        for (engine,low) in [(0,0.001),(1,0.001),(1,40.0)]{
            let settings=Settings{low,high:20000.0,curvature:1.0,invert:0.0,
                mode:Progression::Reciprocal,quality:2};
            let mut stream=Stream::new_extended(rate,1,settings,1,engine,19.0/23.0,
                0.0,0.0,0,4).unwrap();
            stream.set_transform(0.0,19.0,0,1).unwrap();
            stream.set_geometry(350.0,1.0).unwrap();
            let mut output=Vec::with_capacity(input.len());
            for block in input.chunks_exact(128){
                let mut rendered=[0.0f32;128];
                stream.process(block,&mut rendered,128).unwrap();
                output.extend_from_slice(&rendered);
            }
            let latency=stream.latency();
            let target=measured_peak(&output,rate,latency+frame,latency+3*frame,
                18.0,28.0,0.05);
            let rms=(output[latency+frame..latency+3*frame].iter()
                .map(|x|(*x as f64).powi(2)).sum::<f64>()/(2*frame) as f64).sqrt();
            let upper=source_partials.iter().map(|partial|{
                let expected_hz=partial.0*19.0/23.0;
                let measured=measured_peak(&output,rate,latency+frame,latency+3*frame,
                    (expected_hz-12.0).max(60.0),expected_hz+12.0,0.5);
                (partial.0,partial.1,measured.0,measured.1)
            }).collect::<Vec<_>>();
            measurements.push((engine,low,target.0,target.1,rms,upper));
        }
        println!("RECORDED_A0_PCM input={source:?} expected={expected:.3} engines={measurements:?} F=23 H=19 L=0.001");
        for (engine,low,target,magnitude,rms,_) in &measurements{
            if *low<1.0{
                assert!(*rms>0.001,"engine {engine} recorded audio output must not be silent");
                assert!(*target<24.5&&source.0-*target>2.0,
                    "engine {engine} should move the recorded A0 partial below 24Hz; input={source:?}, target={target:.3}, magnitude={magnitude:.3}, rms={rms:.3}, ideal={expected:.3}");
            }
        }

        // Engine B with L=40 excludes bins 1..3 (3*48000/4096 < 40),
        // so this same-recording transform exercises the ordinary FFT-bin path
        // as a baseline for partials above 100Hz. The L=0.001 fallback must
        // retain those already-measurable recorded harmonics.
        let fallback=measurements.iter().find(|m|m.0==1&&m.1<1.0).unwrap();
        let baseline=measurements.iter().find(|m|m.0==1&&m.1>=1.0).unwrap();
        for (index,(source_hz,source_mag,output_hz,output_mag)) in fallback.5.iter().enumerate(){
            if *source_mag<=source.1*0.01{continue;}
            let baseline_mag=baseline.5[index].3;
            assert!(baseline_mag>source_mag*0.01,
                "ordinary Engine B path must retain the recorded partial at {source_hz:.1}Hz: source={source_mag:.3}, baseline={baseline_mag:.3}");
            assert!(*output_mag>=baseline_mag*0.15,
                "low-root Engine B fallback must retain partials outside the low bins: source={source_hz:.1}Hz, transformed={output_hz:.1}Hz, fallback={output_mag:.3}, normal-B={baseline_mag:.3}");
        }
    }

    #[test]
    fn low_bin_fallback_preserves_a_transformed_quiet_upper_tone(){
        // Reproduce the reviewer's mixed spectrum: the 27.5 Hz component
        // needs the low-bin fallback, while the quiet 1171.875 Hz component
        // is still within the requested processing band.
        let rate=48000.0;
        let frames=rate as usize*2;
        let input=(0..frames).map(|i|{
            let t=i as f64/rate;
            (0.5*(TAU*27.5*t).cos()+0.005*(TAU*1171.875*t).cos()) as f32
        }).collect::<Vec<_>>();
        let render=|low:f64|{
            let settings=Settings{low,high:20000.0,curvature:1.0,invert:0.0,
                mode:Progression::Reciprocal,quality:2};
            let mut stream=Stream::new_extended(rate,1,settings,1,1,19.0/23.0,
                0.0,0.0,0,4).unwrap();
            stream.set_transform(0.0,19.0,0,1).unwrap();
            stream.set_geometry(350.0,1.0).unwrap();
            let mut output=vec![0.0f32;frames];
            for (source,destination) in input.chunks_exact(128).zip(output.chunks_exact_mut(128)){
                stream.process(source,destination,128).unwrap();
            }
            (stream.latency(),output)
        };
        let (fallback_latency,fallback)=render(0.001);
        let (baseline_latency,baseline)=render(40.0);
        let start=fallback_latency+rate as usize/2;
        let window=8192;
        let fallback_peak=measured_peak(&fallback,rate,start,start+window,930.0,1000.0,0.25);
        let baseline_start=baseline_latency+rate as usize/2;
        let baseline_peak=measured_peak(&baseline,rate,baseline_start,
            baseline_start+window,930.0,1000.0,0.25);
        println!("mixed-spectrum fallback: fallback={fallback_peak:?}, ordinary-B={baseline_peak:?}, retained={:.6}%",
            fallback_peak.1/baseline_peak.1*100.0);
        assert!(baseline_peak.1>0.01,"ordinary Engine B must retain the transformed 1171.875Hz component: {baseline_peak:?}");
        assert!(fallback_peak.1>=baseline_peak.1*0.15,
            "low-bin Engine B fallback must retain the transformed quiet upper component: fallback={fallback_peak:?}, ordinary-B={baseline_peak:?}");
    }
}

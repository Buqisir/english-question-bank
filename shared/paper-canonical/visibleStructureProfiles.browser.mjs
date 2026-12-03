import projected from 'virtual:eqb-paper-contracts'

export function profileByVersion(profileId, version) {
  return projected.visibleStructure.profiles[`${profileId}@${version}`]
}

export function visibleStructureProfile(authorityRef, profileRef) {
  const { manifestId, manifestVersion, manifestDigest } = authorityRef
  const { authorityProfiles, profiles } = projected.visibleStructure
  const bindings = authorityProfiles[`${manifestId}@${manifestVersion}@${manifestDigest}`]
  const match = bindings?.find(ref => ref.profileId === profileRef.profileId
    && ref.profileVersion === profileRef.profileVersion && ref.profileDigest === profileRef.profileDigest)
  return match ? profiles[`${match.profileId}@${match.profileVersion}`] : null
}
